-- MKS store: delivery only. NOT APPLIED — requires owner approval and an explicitly authorized release.
-- Additive on top of 20261202090000_mks_store.sql. Written for a store with no orders yet (store_orders = 0):
-- the new address check and the status rename assume no existing order rows (the ALTERs fail loudly otherwise).
-- Tested only on local PGlite (scripts/test-store.mjs). Same access policy as the store migration: RLS on,
-- no grants to anon/authenticated, EXECUTE only for service_role.
--
-- Behaviour:
--   * every new order carries a delivery address (city, street + house number, optional apartment/floor/entrance,
--     optional 7-digit postal code) and shipping_agorot = 2000 (flat fee per order, VAT included);
--   * store_checkout computes total_agorot = sum(items at DB prices) + 2000 on the server only; the browser sends
--     an expected total (products + fee) used for comparison; store_price_changed returns the total incl. delivery;
--   * total_agorot (incl. delivery) stays within the existing cap of 500000; products alone up to 498000;
--   * statuses ready -> shipped, collected -> delivered (ready_at/collected_at -> shipped_at/delivered_at);
--   * store_settle is unchanged: it still binds the UPAY expected_amount to total_agorot (which includes delivery);
--   * store_redact_orders clears the address together with name/phone/email/note.
-- The fee 2000 must equal DELIVERY_FEE_AGOROT in lib/store/shared.ts (asserted by scripts/test-store.mjs).

-- 1. Orders: address, shipping, total, statuses.
alter table public.store_orders
  add column ship_city text check (ship_city is null or length(ship_city) between 2 and 60),
  add column ship_street text check (ship_street is null or length(ship_street) between 2 and 100),
  add column ship_unit text check (ship_unit is null or length(ship_unit) between 1 and 60),
  add column ship_zip text check (ship_zip is null or ship_zip ~ '^[0-9]{7}$'),
  add column shipping_agorot integer not null default 2000 check (shipping_agorot = 2000);
-- Address is required until the order is redacted (same rule as name/phone).
alter table public.store_orders add constraint store_orders_address_check
  check (redacted_at is not null or (ship_city is not null and ship_street is not null));

alter table public.store_orders drop constraint store_orders_total_agorot_check;
alter table public.store_orders add constraint store_orders_total_agorot_check
  check (total_agorot <= 500000 and total_agorot - shipping_agorot between 100 and 498000);

alter table public.store_orders drop constraint store_orders_status_check;
alter table public.store_orders add constraint store_orders_status_check
  check (status in ('awaiting_payment','paid','review','cancelled','shipped','delivered'));
alter table public.store_orders rename column ready_at to shipped_at;
alter table public.store_orders rename column collected_at to delivered_at;
comment on column public.store_orders.notify_skipped is
  'Set once when the paid confirmation will never be sent: attempts (5 tries), status (cancelled/review/delivered first), window (not sent within 2 days of payment).';

-- 2. Checkout with address and server-side delivery fee. The old signature is dropped (no callers once deployed
-- together with the server code in this change).
drop function public.store_checkout(uuid, jsonb, text, text, text, text, text, integer, text, text);

-- p_items = [{"productId": uuid, "qty": 1..10}] (1..20 distinct products). Raises:
--   store_invalid, store_unavailable:<ids>, store_limits, store_price_changed:<total incl. delivery>; a reused key → 23505.
create function public.store_checkout(p_key uuid, p_items jsonb, p_name text, p_phone text, p_email text, p_note text,
  p_city text, p_street text, p_unit text, p_zip text,
  p_language text, p_expected integer, p_hash text, p_reference text)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare n integer; ids uuid[]; bad text; items bigint; total bigint; shipping constant integer := 2000;
  o public.store_orders%rowtype; pay uuid;
begin
  if jsonb_typeof(p_items) <> 'array' then raise exception 'store_invalid'; end if;
  n := jsonb_array_length(p_items);
  if n < 1 or n > 20 or exists (
    select 1 from jsonb_array_elements(p_items) e
    where jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'qty') <> 'number'
      or (e->>'qty') !~ '^[0-9]{1,2}$' or (e->>'qty')::int not between 1 and 10
      or coalesce(e->>'productId','') !~ '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
  ) then raise exception 'store_invalid'; end if;
  -- Address: required city and street (the server already trimmed and filtered control/BIDI characters).
  if length(btrim(coalesce(p_city,''))) not between 2 and 60
    or length(btrim(coalesce(p_street,''))) not between 2 and 100
    or length(btrim(coalesce(p_unit,''))) > 60
    or coalesce(p_city,'') ~ '[[:cntrl:]]' or coalesce(p_street,'') ~ '[[:cntrl:]]' or coalesce(p_unit,'') ~ '[[:cntrl:]]'
    or (nullif(p_zip,'') is not null and p_zip !~ '^[0-9]{7}$') then
    raise exception 'store_invalid';
  end if;
  ids := array(select distinct (e->>'productId')::uuid from jsonb_array_elements(p_items) e);
  if cardinality(ids) <> n then raise exception 'store_invalid'; end if;
  -- Share lock: a concurrent price edit waits until this order is committed with the price it saw.
  perform 1 from public.store_products where id = any(ids) order by id for share;
  bad := (select string_agg(x::text, ',' order by x) from unnest(ids) x
    where not exists (select 1 from public.store_products p where p.id = x and p.active and p.in_stock and p.price_agorot is not null));
  if bad is not null then raise exception 'store_unavailable:%', bad; end if;
  items := (select sum(p.price_agorot::bigint * (e->>'qty')::int) from jsonb_array_elements(p_items) e
    join public.store_products p on p.id = (e->>'productId')::uuid);
  if items > 500000 - shipping then raise exception 'store_limits'; end if;
  total := items + shipping;
  if p_expected is distinct from total then raise exception 'store_price_changed:%', total; end if;
  insert into public.store_orders(token_hash, idempotency_key, name, phone, email, note, language, total_agorot, shipping_agorot,
      ship_city, ship_street, ship_unit, ship_zip)
    values (p_hash, p_key, p_name, p_phone, nullif(p_email,''), nullif(p_note,''), p_language, total, shipping,
      btrim(p_city), btrim(p_street), nullif(btrim(coalesce(p_unit,'')),''), nullif(p_zip,'')) returning * into o;
  insert into public.store_order_items(order_id, product_id, name_he, brand, model, manufacturer, country_of_origin, warranty_he,
      age_months, under3_warning, small_parts_warning, qty, unit_agorot, line_agorot)
    select o.id, p.id, p.name_he, p.brand, p.model, p.manufacturer, p.country_of_origin, p.warranty_he,
      p.age_months, p.under3_warning, p.small_parts_warning,
      (e->>'qty')::int, p.price_agorot, p.price_agorot * (e->>'qty')::int
    from jsonb_array_elements(p_items) e join public.store_products p on p.id = (e->>'productId')::uuid;
  insert into public.upay_payments(reference, purpose, target_id, expected_amount)
    values (p_reference, 'store_order', o.id, total::numeric / 100) returning id into pay;
  update public.store_orders set upay_payment_id = pay where id = o.id;
  return jsonb_build_object('id', o.id, 'number', o.number, 'items_agorot', items, 'shipping_agorot', shipping, 'total_agorot', total);
end $$;

-- 3. Retention: the delivery address is personal data and is cleared with the contact fields.
create or replace function public.store_redact_orders(p_checked uuid[], p_verified_after timestamptz) returns integer
language plpgsql security invoker set search_path = public as $$
declare c record; done integer := 0;
begin
  for c in select o.id, o.upay_payment_id from public.store_orders o
    where o.paid_at is null and o.review_reason is null and o.redacted_at is null
      and o.status in ('awaiting_payment','cancelled') and o.created_at < now() - interval '30 days'
      and (o.upay_payment_id is null or o.upay_payment_id = any(p_checked))
    order by o.created_at limit 100 for update skip locked
  loop
    if c.upay_payment_id is not null then
      perform 1 from public.upay_payments p where p.id = c.upay_payment_id and p.target_id = c.id
        and p.status in ('created','failed') and p.last_verify_at >= p_verified_after
        and p.raw_lookup -> 'decision' ->> 'reason' in ('no_transaction','declined') for update;
      if not found then continue; end if;
    end if;
    update public.store_orders set name = null, phone = null, email = null, note = null,
      ship_city = null, ship_street = null, ship_unit = null, ship_zip = null, redacted_at = now() where id = c.id;
    done := done + 1;
  end loop;
  update public.store_cancel_requests set id_number_enc = null
    where id_number_enc is not null and (resolved_at is not null or created_at < now() - interval '30 days');
  update public.store_cancel_requests set phone = null, reason = null, name = null
    where resolved_at < now() - interval '365 days' and (phone is not null or reason is not null or name is not null);
  return done;
end $$;

-- 4. Staff status changes: shipped (from paid/review), delivered (from shipped), cancelled; audited in the same transaction.
create or replace function public.store_set_status(p_id uuid, p_actor uuid, p_status text) returns text
language plpgsql security invoker set search_path = public as $$
declare o public.store_orders%rowtype;
begin
  select * into o from public.store_orders where id = p_id for update;
  if not found then return 'not_found'; end if;
  if not ((p_status = 'shipped' and o.status in ('paid','review'))
       or (p_status = 'delivered' and o.status = 'shipped')
       or (p_status = 'cancelled' and o.status in ('awaiting_payment','paid','review','shipped'))) then
    return 'bad_transition';
  end if;
  update public.store_orders set status = p_status,
    shipped_at = case when p_status = 'shipped' then now() else shipped_at end,
    delivered_at = case when p_status = 'delivered' then now() else delivered_at end,
    cancelled_at = case when p_status = 'cancelled' then now() else cancelled_at end
  where id = p_id;
  insert into public.audit_log(actor_id,actor_type,action,entity_type,entity_id,metadata)
    values(p_actor,'user','store_order_' || p_status,'store_order',p_id,jsonb_build_object('from',o.status));
  return 'ok';
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'store_checkout(uuid,jsonb,text,text,text,text,text,text,text,text,text,integer,text,text)',
    'store_redact_orders(uuid[],timestamptz)', 'store_set_status(uuid,uuid,text)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- Verification after applying (read-only):
--   select column_name, data_type, column_default, is_nullable from information_schema.columns
--     where table_schema='public' and table_name='store_orders'
--       and column_name in ('ship_city','ship_street','ship_unit','ship_zip','shipping_agorot','shipped_at','delivered_at','ready_at','collected_at');
--   select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid='public.store_orders'::regclass
--     and conname in ('store_orders_status_check','store_orders_total_agorot_check','store_orders_address_check','store_orders_shipping_agorot_check');
--   select p.oid::regprocedure, has_function_privilege('anon', p.oid, 'EXECUTE') anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') auth,
--     has_function_privilege('service_role', p.oid, 'EXECUTE') service from pg_proc p join pg_namespace n on n.oid=p.pronamespace
--     where n.nspname='public' and p.proname in ('store_checkout','store_redact_orders','store_set_status','store_settle');
--   select relname, relrowsecurity from pg_class where relname in ('store_orders','store_order_items','store_products','store_cancel_requests');
--   select count(*) from public.store_orders;                                    -- expected 0
--   select count(*) from public.store_orders where status in ('ready','collected'); -- expected 0

-- MKS — MAGIC KIDS STORE (MVP). NOT APPLIED — requires owner approval.
-- Tested only on local PGlite (scripts/test-store.mjs). Apply only in an explicitly authorized release, after the
-- Stage 3 migration. All access is through the server (service_role); no anon/authenticated grants.
--
-- Storage (NOT created by this migration; create only after owner approval):
--   bucket `store-products`, public read, images only (image/jpeg, image/png, image/webp), file_size_limit 3 MB.
--   Product images only (no people/children). Until it exists, admin image upload answers 503 storage_unavailable.
--
-- Catalog import: scripts/import-mks-catalog.mjs (offline; inserts drafts by legacy_id, never activates).
-- Behaviour: prices and totals come from store_products inside store_checkout (the browser sends id+qty and an
-- expected total used only for comparison). A paid order is only ever set by store_settle after the shared UPAY
-- verification marked the payment 'paid'; mismatches, duplicates and late payments go to review.

-- 1. UPAY ledger: new purpose, one payment row per order, own reconcile lane and lease.
alter table public.upay_payments drop constraint upay_payments_purpose_check;
alter table public.upay_payments add constraint upay_payments_purpose_check
  check (purpose in ('test','adhd_payment','prescription_renewal','payment_link','store_order'));
create unique index upay_store_target on public.upay_payments(target_id) where purpose = 'store_order';
alter table public.upay_payments add column store_checked_at timestamptz;
create index upay_store_checks on public.upay_payments(store_checked_at nulls first, created_at) where purpose = 'store_order';
insert into public.upay_cron_leases(name) values ('upay-store') on conflict (name) do nothing;

-- 2. Catalog. Imported legacy products arrive inactive (draft) with the old price only as a suggestion.
-- ref_* and suggested_price_agorot are internal (admin only) and never returned by the public API.
create table public.store_products (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]{2,60}$'),
  legacy_id text unique check (legacy_id is null or legacy_id ~ '^[a-z0-9-]{2,64}$'),
  name_he text not null check (length(name_he) between 2 and 100),
  name_ar text check (name_ar is null or length(name_ar) between 2 and 100),
  name_en text check (name_en is null or length(name_en) between 2 and 100),
  description_he text not null default '' check (length(description_he) <= 4000),
  description_ar text check (description_ar is null or length(description_ar) <= 4000),
  description_en text check (description_en is null or length(description_en) <= 4000),
  price_agorot integer check (price_agorot is null or price_agorot between 100 and 500000),
  suggested_price_agorot integer check (suggested_price_agorot is null or suggested_price_agorot between 1 and 500000),
  collection text not null default 'games' check (collection in ('adhd','games','baby')),
  category text check (category is null or length(category) between 1 and 60),
  brand text check (brand is null or length(brand) <= 100),
  model text check (model is null or length(model) <= 60),
  players text check (players is null or length(players) <= 40),
  pieces integer check (pieces is null or pieces between 1 and 100000),
  age_months integer check (age_months is null or age_months between 0 and 216),
  age_label_he text check (age_label_he is null or length(age_label_he) <= 40),
  age_label_ar text check (age_label_ar is null or length(age_label_ar) <= 40),
  age_label_en text check (age_label_en is null or length(age_label_en) <= 40),
  -- Details document (Consumer Protection Law s.14ג(ב)); unknown until the owner enters them.
  manufacturer text check (manufacturer is null or length(manufacturer) <= 100),
  country_of_origin text check (country_of_origin is null or length(country_of_origin) <= 60),
  warranty_he text check (warranty_he is null or length(warranty_he) <= 300),
  -- under3_warning: "not intended for children under 3" only; derived from age_months >= 36 by store_product_guard.
  -- small_parts_warning: the small parts / choking hazard line; only an explicit staff decision sets it.
  under3_warning boolean not null default false,
  small_parts_warning boolean not null default false,
  active boolean not null default false,
  in_stock boolean not null default false,
  sort integer not null default 0,
  image_paths text[] not null default '{}' check (cardinality(image_paths) <= 6),
  demo boolean not null default false,
  ref_cost_agorot integer check (ref_cost_agorot is null or ref_cost_agorot between 0 and 10000000),
  ref_shop text check (ref_shop is null or length(ref_shop) <= 60),
  ref_url text check (ref_url is null or (length(ref_url) <= 500 and ref_url ~ '^https://')),
  ref_checked_at date,
  created_by uuid, updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not active or (price_agorot is not null and age_months is not null))
);
create index store_products_public on public.store_products(sort, created_at) where active;

-- A product becomes active only with a price, an age set by staff, and after staff confirmed stock
-- (in_stock = true at activation). Afterwards in_stock may be switched off ("out of stock", not purchasable).
create function public.store_product_guard() returns trigger
language plpgsql security invoker set search_path = public as $$
declare missing text[] := '{}';
begin
  -- Authoritative: "not intended for children under 3" follows the age (3+). Never set by hand.
  new.under3_warning := coalesce(new.age_months >= 36, false);
  if new.active and (tg_op = 'INSERT' or not old.active) then
    if new.price_agorot is null then missing := missing || 'price'::text; end if;
    if not new.in_stock then missing := missing || 'stock'::text; end if;
    if new.age_months is null then missing := missing || 'age'::text; end if;
    if cardinality(missing) > 0 then
      raise exception 'store_activation_blocked:%', array_to_string(missing, ',') using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
create trigger store_product_guard before insert or update on public.store_products
  for each row execute function public.store_product_guard();

-- Every staff write to the catalog is audited in the same transaction (the server always sets updated_by;
-- the offline import leaves it null and is recorded as actor_type 'system').
create function public.audit_store_product() returns trigger
language plpgsql security invoker set search_path = public as $$
begin
  insert into public.audit_log(actor_id,actor_type,action,entity_type,entity_id,metadata)
    values(new.updated_by,case when new.updated_by is null then 'system' else 'user' end,
      case when tg_op='INSERT' then 'store_product_created' else 'store_product_updated' end,
      'store_product',new.id,jsonb_build_object('price_agorot',new.price_agorot,'active',new.active,'in_stock',new.in_stock,
        'age_months',new.age_months,'small_parts_warning',new.small_parts_warning));
  return new;
end $$;
create trigger audit_store_product after insert or update on public.store_products
  for each row execute function public.audit_store_product();

-- 3. Orders. Contact fields are cleared for abandoned orders (store_redact_orders); paid orders are kept.
create sequence public.store_order_number minvalue 100001 maxvalue 999999 start 100001 no cycle;
create table public.store_orders (
  id uuid primary key default gen_random_uuid(),
  number text not null unique default ('MKS-' || nextval('public.store_order_number')::text) check (number ~ '^MKS-[0-9]{6}$'),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  idempotency_key uuid not null unique,
  status text not null default 'awaiting_payment'
    check (status in ('awaiting_payment','paid','review','cancelled','ready','collected')),
  name text check (name is null or length(name) between 2 and 100),
  phone text check (phone is null or phone ~ '^\+9725[0-9]{8}$'),
  email text check (email is null or (length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
  note text check (note is null or length(note) <= 300),
  language text not null check (language in ('he','ar','en')),
  total_agorot integer not null check (total_agorot between 100 and 500000),
  upay_payment_id uuid unique references public.upay_payments(id),
  paid_at timestamptz,
  review_reason text check (review_reason in ('mismatch','duplicate','late','binding')),
  extra_cashiers text[] not null default '{}',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours',
  ready_at timestamptz, collected_at timestamptz, cancelled_at timestamptz,
  notified_at timestamptz, redacted_at timestamptz,
  -- Confirmation retries (WhatsApp flag): rotated oldest-attempt-first, at most 5 attempts.
  notify_attempts integer not null default 0 check (notify_attempts between 0 and 5), notify_last_at timestamptz,
  -- Set once when the paid confirmation will never be sent: 'attempts' (5 tries), 'status' (cancelled/review/
  -- collected first), 'window' (not sent within 2 days of payment). Audited as store_paid_confirmation_skipped.
  notify_skipped text check (notify_skipped in ('attempts','status','window')),
  check (redacted_at is not null or (name is not null and phone is not null)),
  check (status <> 'paid' or paid_at is not null)
);
create index store_orders_notify on public.store_orders(notify_last_at nulls first, paid_at)
  where notified_at is null and notify_skipped is null and paid_at is not null;
create index store_orders_admin on public.store_orders(created_at desc);
create index store_orders_retention on public.store_orders(created_at) where redacted_at is null and paid_at is null;

create table public.store_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.store_orders(id) on delete cascade,
  product_id uuid not null references public.store_products(id),
  name_he text not null,
  -- Snapshot for the order details document (s.14ג(ב)) as it was at purchase.
  brand text, model text, manufacturer text, country_of_origin text, warranty_he text,
  age_months integer, under3_warning boolean not null default false, small_parts_warning boolean not null default false,
  qty integer not null check (qty between 1 and 10),
  unit_agorot integer not null check (unit_agorot between 100 and 500000),
  line_agorot integer not null,
  unique (order_id, product_id),
  check (line_agorot = qty * unit_agorot)
);

-- 4. Cancellation requests (Consumer Protection Law s.14ט, incl. name and ID number per 14ט(ג)). Records only;
-- refunds stay manual. id_number_enc is AES-256-GCM ciphertext made by the server (key from a server secret);
-- it is cleared when staff resolve the request and in any case after 30 days.
create table public.store_cancel_requests (
  id uuid primary key default gen_random_uuid(),
  order_number text not null check (order_number ~ '^MKS-[0-9]{6}$'),
  name text check (name is null or length(name) between 2 and 100),
  id_number_enc text check (id_number_enc is null or id_number_enc ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{8,64}\.[A-Za-z0-9_-]{22}$'),
  phone text check (phone is null or phone ~ '^\+[1-9][0-9]{6,14}$'),
  reason text check (reason is null or length(reason) <= 500),
  language text not null default 'he' check (language in ('he','ar','en')),
  matched_order_id uuid references public.store_orders(id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz, resolved_by uuid,
  resolved_note text check (resolved_note is null or length(resolved_note) <= 300)
);
create index store_cancel_open on public.store_cancel_requests(created_at desc) where resolved_at is null;

alter table public.store_products enable row level security;
alter table public.store_orders enable row level security;
alter table public.store_order_items enable row level security;
alter table public.store_cancel_requests enable row level security;
revoke all on public.store_products, public.store_orders, public.store_order_items, public.store_cancel_requests
  from public, anon, authenticated;
grant select, insert, update on public.store_products, public.store_orders, public.store_cancel_requests to service_role;
grant select, insert on public.store_order_items to service_role;
revoke all on sequence public.store_order_number from public, anon, authenticated;
grant usage on sequence public.store_order_number to service_role;

-- 5. Checkout: one transaction creates the order, its item snapshot and the UPAY attempt.
-- p_items = [{"productId": uuid, "qty": 1..10}] (1..20 distinct products). Raises:
--   store_invalid, store_unavailable:<ids>, store_limits, store_price_changed:<total>; a reused key → 23505.
create function public.store_checkout(p_key uuid, p_items jsonb, p_name text, p_phone text, p_email text, p_note text,
  p_language text, p_expected integer, p_hash text, p_reference text)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare n integer; ids uuid[]; bad text; total bigint; o public.store_orders%rowtype; pay uuid;
begin
  if jsonb_typeof(p_items) <> 'array' then raise exception 'store_invalid'; end if;
  n := jsonb_array_length(p_items);
  if n < 1 or n > 20 or exists (
    select 1 from jsonb_array_elements(p_items) e
    where jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'qty') <> 'number'
      or (e->>'qty') !~ '^[0-9]{1,2}$' or (e->>'qty')::int not between 1 and 10
      or coalesce(e->>'productId','') !~ '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
  ) then raise exception 'store_invalid'; end if;
  ids := array(select distinct (e->>'productId')::uuid from jsonb_array_elements(p_items) e);
  if cardinality(ids) <> n then raise exception 'store_invalid'; end if;
  -- Share lock: a concurrent price edit waits until this order is committed with the price it saw.
  perform 1 from public.store_products where id = any(ids) order by id for share;
  bad := (select string_agg(x::text, ',' order by x) from unnest(ids) x
    where not exists (select 1 from public.store_products p where p.id = x and p.active and p.in_stock and p.price_agorot is not null));
  if bad is not null then raise exception 'store_unavailable:%', bad; end if;
  total := (select sum(p.price_agorot::bigint * (e->>'qty')::int) from jsonb_array_elements(p_items) e
    join public.store_products p on p.id = (e->>'productId')::uuid);
  if total > 500000 then raise exception 'store_limits'; end if;
  if p_expected is distinct from total then raise exception 'store_price_changed:%', total; end if;
  insert into public.store_orders(token_hash, idempotency_key, name, phone, email, note, language, total_agorot)
    values (p_hash, p_key, p_name, p_phone, nullif(p_email,''), nullif(p_note,''), p_language, total) returning * into o;
  insert into public.store_order_items(order_id, product_id, name_he, brand, model, manufacturer, country_of_origin, warranty_he,
      age_months, under3_warning, small_parts_warning, qty, unit_agorot, line_agorot)
    select o.id, p.id, p.name_he, p.brand, p.model, p.manufacturer, p.country_of_origin, p.warranty_he,
      p.age_months, p.under3_warning, p.small_parts_warning,
      (e->>'qty')::int, p.price_agorot, p.price_agorot * (e->>'qty')::int
    from jsonb_array_elements(p_items) e join public.store_products p on p.id = (e->>'productId')::uuid;
  insert into public.upay_payments(reference, purpose, target_id, expected_amount)
    values (p_reference, 'store_order', o.id, total::numeric / 100) returning id into pay;
  update public.store_orders set upay_payment_id = pay where id = o.id;
  return jsonb_build_object('id', o.id, 'number', o.number, 'total_agorot', total);
end $$;

-- 6. Settlement after the shared verification. Never fulfils a mismatch, duplicate, cancelled or late order.
create function public.store_settle(p_pay uuid) returns boolean
language plpgsql security invoker set search_path = public as $$
declare p public.upay_payments%rowtype; o public.store_orders%rowtype; reason text; cashiers text[] := '{}';
begin
  select * into p from public.upay_payments where id = p_pay;
  if not found or p.purpose <> 'store_order' or p.status not in ('paid','mismatch') then return false; end if;
  select * into o from public.store_orders where id = p.target_id for update;
  if not found or o.upay_payment_id is distinct from p.id then return false; end if;
  select * into p from public.upay_payments where id = p_pay for update;
  if p.target_settled_at is not null then return true; end if;
  if p.expected_amount * 100 <> o.total_agorot then reason := 'binding';
  elsif p.status = 'mismatch' then
    reason := case when p.raw_lookup -> 'decision' ->> 'reason' = 'multiple_paid' then 'duplicate' else 'mismatch' end;
    cashiers := array(select distinct (tx ->> 'cashierid') from jsonb_array_elements(coalesce(p.raw_lookup -> 'transactions','[]')) tx
      where tx ->> 'transferstatus' = 'S' and tx ->> 'cashierid' ~ '^[0-9]{1,20}$'
        and tx ->> 'productdescription' ~ ('(^|[[:space:]])' || p.reference || '([[:space:]]|$)') limit 20);
  elsif o.status <> 'awaiting_payment' or o.redacted_at is not null or p.paid_at >= o.expires_at then reason := 'late';
  end if;
  update public.store_orders set
    status = case when o.status <> 'awaiting_payment' then status when reason is null then 'paid' else 'review' end,
    paid_at = case when reason is null then p.paid_at else paid_at end,
    review_reason = coalesce(review_reason, reason),
    extra_cashiers = case when cardinality(cashiers) > 0 then cashiers else extra_cashiers end
  where id = o.id;
  update public.upay_payments set target_settled_at = now() where id = p.id;
  return true;
end $$;

-- Successful cashier ids from a fresh lookup other than the credited one: a paid order goes back to review.
create function public.store_flag_duplicate(p_pay uuid, p_cashiers text[]) returns void
language plpgsql security invoker set search_path = public as $$
begin
  update public.store_orders o set review_reason = coalesce(o.review_reason, 'duplicate'),
    status = case when o.status = 'paid' then 'review' else o.status end,
    extra_cashiers = array(select distinct x from unnest(o.extra_cashiers || p_cashiers) x
      where x ~ '^[0-9]{1,20}$' and x <> p.upay_cashierid order by x limit 20)
  from public.upay_payments p
  where p.id = p_pay and p.target_id = o.id and o.upay_payment_id = p.id and p.purpose = 'store_order' and p.status = 'paid'
    and exists (select 1 from unnest(p_cashiers) x where x ~ '^[0-9]{1,20}$' and x <> p.upay_cashierid);
end $$;

-- Abandoned orders older than 30 days lose their contact fields once a recent lookup found no payment or a decline.
-- Resolved cancellation requests lose phone and reason after 365 days.
create function public.store_redact_orders(p_checked uuid[], p_verified_after timestamptz) returns integer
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
    update public.store_orders set name = null, phone = null, email = null, note = null, redacted_at = now() where id = c.id;
    done := done + 1;
  end loop;
  update public.store_cancel_requests set id_number_enc = null
    where id_number_enc is not null and (resolved_at is not null or created_at < now() - interval '30 days');
  update public.store_cancel_requests set phone = null, reason = null, name = null
    where resolved_at < now() - interval '365 days' and (phone is not null or reason is not null or name is not null);
  return done;
end $$;

-- 7. Staff actions with the audit row in the same transaction.
create function public.store_set_status(p_id uuid, p_actor uuid, p_status text) returns text
language plpgsql security invoker set search_path = public as $$
declare o public.store_orders%rowtype;
begin
  select * into o from public.store_orders where id = p_id for update;
  if not found then return 'not_found'; end if;
  if not ((p_status = 'ready' and o.status in ('paid','review'))
       or (p_status = 'collected' and o.status = 'ready')
       or (p_status = 'cancelled' and o.status in ('awaiting_payment','paid','review','ready'))) then
    return 'bad_transition';
  end if;
  update public.store_orders set status = p_status,
    ready_at = case when p_status = 'ready' then now() else ready_at end,
    collected_at = case when p_status = 'collected' then now() else collected_at end,
    cancelled_at = case when p_status = 'cancelled' then now() else cancelled_at end
  where id = p_id;
  insert into public.audit_log(actor_id,actor_type,action,entity_type,entity_id,metadata)
    values(p_actor,'user','store_order_' || p_status,'store_order',p_id,jsonb_build_object('from',o.status));
  return 'ok';
end $$;

create function public.store_resolve_cancel(p_id uuid, p_actor uuid, p_note text) returns boolean
language plpgsql security invoker set search_path = public as $$
begin
  update public.store_cancel_requests set resolved_at = now(), resolved_by = p_actor, resolved_note = nullif(p_note,''), id_number_enc = null
    where id = p_id and resolved_at is null;
  if not found then return false; end if;
  insert into public.audit_log(actor_id,actor_type,action,entity_type,entity_id,metadata)
    values(p_actor,'user','store_cancel_request_resolved','store_cancel_request',p_id,'{}');
  return true;
end $$;

do $$
declare f text;
begin
  foreach f in array array['audit_store_product()', 'store_product_guard()',
    'store_checkout(uuid,jsonb,text,text,text,text,text,integer,text,text)', 'store_settle(uuid)',
    'store_flag_duplicate(uuid,text[])', 'store_redact_orders(uuid[],timestamptz)',
    'store_set_status(uuid,uuid,text)', 'store_resolve_cancel(uuid,uuid,text)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

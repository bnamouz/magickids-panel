-- Stage 3: rollout remains gated in application code. Apply before enabling either feature.
alter table public.upay_payments drop constraint upay_payments_purpose_check;
alter table public.upay_payments add constraint upay_payments_purpose_check
  check (purpose in ('test','adhd_payment','prescription_renewal','payment_link'));
create unique index upay_stage3_target on public.upay_payments(purpose,target_id)
  where purpose in ('prescription_renewal','payment_link');
alter table public.upay_payments add column stage3_checked_at timestamptz;
create index upay_stage3_checks on public.upay_payments(stage3_checked_at nulls first, created_at)
  where purpose in ('prescription_renewal','payment_link');
insert into public.upay_cron_leases(name) values ('upay-stage-three') on conflict (name) do nothing;

alter table public.prescription_renewal_requests drop constraint prescription_renewal_requests_payment_method_check,
  drop constraint prescription_renewal_requests_status_check,
  alter column proof_path drop not null, alter column proof_type drop not null;
alter table public.prescription_renewal_requests
  add constraint prescription_payment_method check (payment_method in ('bank','bit','card')),
  add constraint prescription_payment_proof check ((payment_method = 'card' and proof_path is null and proof_type is null)
     or (payment_method in ('bank','bit') and proof_path is not null and proof_type is not null)),
  add constraint prescription_request_status check (status in ('uploading','awaiting_card','card_expired','card_review','card_closed','pending','issued','rejected')),
  add constraint prescription_card_status check (payment_method='card' or status not in ('awaiting_card','card_expired','card_review','card_closed'));
create index prescription_card_open_patient on public.prescription_renewal_requests(patient_id)
  where status in ('uploading','awaiting_card','card_review','pending');

create table public.payment_links (
  id uuid primary key default gen_random_uuid(),
  prescription_id uuid unique,
  category text not null check (category in ('home_moxo','therapy','abroad','class','home_visit_phone','other','prescription')),
  note text check (length(note) <= 140),
  name text check (length(name) between 2 and 100),
  child_name text check (length(child_name) between 2 and 100),
  phone text check (phone ~ '^\+[1-9][0-9]{6,14}$'),
  language text not null check (language in ('he','ar','en')),
  amount_agorot integer not null check (amount_agorot between 1 and 10000000),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  generation integer not null default 1,
  idempotency_key uuid,
  created_by uuid,
  source text generated always as (case when prescription_id is not null then 'prescription'
    when created_by is not null then 'staff' else 'parent' end) stored,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '14 days',
  revoked_at timestamptz,
  redacted_at timestamptz,
  upay_payment_id uuid unique references public.upay_payments(id),
  paid_at timestamptz,
  review_reason text check (review_reason in ('mismatch','duplicate','late','binding')),
  extra_cashiers text[] not null default '{}',
  unique(created_by,idempotency_key),
  check ((prescription_id is not null) = (category = 'prescription')),
  check ((idempotency_key is not null) = (prescription_id is null)),
  check (source <> 'prescription' or (created_by is null and name is null and phone is null and note is null)),
  check (source = 'parent' or child_name is null),
  check (source <> 'parent' or (note is null
     and (redacted_at is not null or (name is not null and child_name is not null and phone is not null))
     and case when category='home_moxo' then amount_agorot=94400 else amount_agorot between 100 and 500000 end))
);
alter table public.payment_links enable row level security;
revoke all on public.payment_links from public, anon, authenticated;
grant select,insert,update on public.payment_links to service_role;
create index payment_links_retention on public.payment_links(expires_at) where redacted_at is null and paid_at is null;
create unique index payment_links_parent_intent on public.payment_links(idempotency_key) where source = 'parent';

create function public.audit_payment_link_create() returns trigger
language plpgsql security invoker set search_path = public as $$
begin
  if new.created_by is not null then
    insert into public.audit_log(actor_id,actor_type,action,entity_type,entity_id,metadata)
      values(new.created_by,'user','payment_link_created','payment_link',new.id,'{}');
  end if;
  return new;
end $$;
create trigger audit_payment_link_create after insert on public.payment_links
  for each row execute function public.audit_payment_link_create();
revoke execute on function public.audit_payment_link_create() from public, anon, authenticated;
grant execute on function public.audit_payment_link_create() to service_role;

-- Avoid concurrent payments for parallel submissions of the same patient's renewal. A known unpaid
-- attempt has to be resolved before another request can be taken; clinical states stay independent.
create function public.lock_prescription_payment() returns trigger
language plpgsql security invoker set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('rx:' || new.patient_id, 0));
  if exists (
    select 1 from public.prescription_renewal_requests r
    where r.patient_id = new.patient_id
      and (r.payment_method = 'card' or new.payment_method = 'card')
      and r.status in ('uploading','awaiting_card','card_review','pending')
  ) then raise exception 'prescription_payment_in_progress' using errcode = '23505'; end if;
  return new;
end $$;
create trigger lock_prescription_payment before insert on public.prescription_renewal_requests
  for each row execute function public.lock_prescription_payment();
revoke execute on function public.lock_prescription_payment() from public, anon, authenticated;
grant execute on function public.lock_prescription_payment() to service_role;

-- Claim an existing link and create its bound order in one transaction.
-- Public GET and a browser retry after an ambiguous response never issue a second hosted form.
create function public.stage3_checkout(p_id uuid, p_hash text, p_reference text)
returns text language plpgsql security invoker set search_path = public as $$
declare l public.payment_links%rowtype; r public.prescription_renewal_requests%rowtype; pay uuid; purpose text;
begin
  select * into l from public.payment_links where id=p_id and token_hash=p_hash for update;
  if not found or l.revoked_at is not null or l.expires_at <= now() or l.review_reason is not null
    or l.paid_at is not null or l.upay_payment_id is not null then return 'closed'; end if;
  purpose := case when l.prescription_id is null then 'payment_link' else 'prescription_renewal' end;
  if l.prescription_id is not null then
    select * into r from public.prescription_renewal_requests where id=l.prescription_id for update;
    if not found or r.payment_method <> 'card' or r.status <> 'uploading' or r.amount_ils::bigint * 100 <> l.amount_agorot
      then return 'closed'; end if;
    update public.prescription_renewal_requests set status='awaiting_card', updated_at=now() where id=r.id;
  end if;
  insert into public.upay_payments(reference,purpose,target_id,expected_amount,created_by)
    values(p_reference,purpose,l.id,l.amount_agorot::numeric/100,l.created_by) returning id into pay;
  update public.payment_links set upay_payment_id=pay where id=l.id;
  return 'started';
end $$;
revoke execute on function public.stage3_checkout(uuid,text,text) from public, anon, authenticated;
grant execute on function public.stage3_checkout(uuid,text,text) to service_role;

-- A payer's submission creates only an unallocated payment record. The hosted attempt and
-- its source are committed together; replaying the client operation key cannot create a new form.
create function public.stage3_parent_checkout(p_key uuid, p_category text, p_name text, p_child_name text,
  p_phone text, p_language text, p_amount integer, p_hash text, p_reference text)
returns uuid language plpgsql security invoker set search_path = public as $$
declare link_id uuid;
begin
  insert into public.payment_links(idempotency_key,category,name,child_name,phone,language,amount_agorot,token_hash)
    values(p_key,p_category,p_name,p_child_name,p_phone,p_language,
      case when p_category='home_moxo' then 94400 else p_amount end,p_hash) returning id into link_id;
  if public.stage3_checkout(link_id,p_hash,p_reference) is distinct from 'started' then
    raise exception 'stage3_parent_checkout_failed';
  end if;
  return link_id;
end $$;
revoke execute on function public.stage3_parent_checkout(uuid,text,text,text,text,text,integer,text,text) from public, anon, authenticated;
grant execute on function public.stage3_parent_checkout(uuid,text,text,text,text,text,integer,text,text) to service_role;

-- Rotation is only permitted before a hosted form has escaped to a browser. Revocation can
-- still close an in-progress link; any later validated capture is then a review, not fulfilment.
create function public.stage3_change_link(p_id uuid, p_actor uuid, p_action text, p_hash text default null)
returns boolean language plpgsql security invoker set search_path = public as $$
declare l public.payment_links%rowtype;
begin
  select * into l from public.payment_links where id=p_id and prescription_id is null for update;
  if not found or l.paid_at is not null or l.review_reason is not null
    or l.revoked_at is not null or l.expires_at <= now() then return false; end if;
  if p_action = 'rotate' and l.source='staff' and l.upay_payment_id is null then
    update public.payment_links set token_hash=p_hash,generation=generation+1 where id=l.id;
  elsif p_action = 'revoke' then
    update public.payment_links set revoked_at=now() where id=l.id;
  else return false; end if;
  insert into public.audit_log(actor_id,actor_type,action,entity_type,entity_id,metadata)
    values(p_actor,'user','payment_link_' || p_action,'payment_link',l.id,'{}');
  return true;
end $$;
revoke execute on function public.stage3_change_link(uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function public.stage3_change_link(uuid,uuid,text,text) to service_role;

-- Atomic source settlement. UPAY verification is already persisted in upay_payments; this function
-- rechecks the exact binding and updates both the billing and clinical-review state (never issuance).
create function public.stage3_settle(p_pay uuid) returns boolean language plpgsql security invoker set search_path = public as $$
declare p public.upay_payments%rowtype; l public.payment_links%rowtype; r public.prescription_renewal_requests%rowtype;
  reason text; cashiers text[] := '{}';
begin
  select * into p from public.upay_payments where id=p_pay;
  if not found or p.purpose not in ('prescription_renewal','payment_link') or p.status not in ('paid','mismatch') then return false; end if;
  select * into l from public.payment_links where id=p.target_id for update;
  if not found or l.upay_payment_id is distinct from p.id then return false; end if;
  select * into p from public.upay_payments where id=p_pay for update;
  if p.target_settled_at is not null then return true; end if;
  if (l.prescription_id is null) <> (p.purpose = 'payment_link') or p.expected_amount*100 <> l.amount_agorot then reason:='binding';
  elsif p.status='mismatch' then
    reason:=case when p.raw_lookup -> 'decision' ->> 'reason' = 'multiple_paid' then 'duplicate' else 'mismatch' end;
    cashiers := array(select distinct (tx ->> 'cashierid') from jsonb_array_elements(p.raw_lookup -> 'transactions') tx
      where tx ->> 'transferstatus' = 'S' and tx ->> 'cashierid' ~ '^[0-9]{1,20}$'
        and tx ->> 'productdescription' ~ ('(^|[[:space:]])' || p.reference || '([[:space:]]|$)') limit 20);
  elsif l.revoked_at is not null or l.redacted_at is not null or p.paid_at >= l.expires_at then reason:='late'; end if;
  if l.prescription_id is not null then
    select * into r from public.prescription_renewal_requests where id=l.prescription_id for update;
    if not found or r.payment_method <> 'card' then
      reason := coalesce(reason,'binding');
    elsif r.status <> 'awaiting_card' then
      reason := coalesce(reason,'late');
      update public.prescription_renewal_requests set status='card_review', updated_at=now()
        where id=r.id and status='card_expired';
    else
      update public.prescription_renewal_requests set
        status=case when reason is null then 'pending' else 'card_review' end, updated_at=now() where id=r.id;
    end if;
  end if;
  update public.payment_links set
    paid_at=case when reason is null then p.paid_at else paid_at end,
    review_reason=coalesce(review_reason,reason),
    extra_cashiers=case when cardinality(cashiers) > 0 then cashiers else extra_cashiers end where id=l.id;
  update public.upay_payments set target_settled_at=now() where id=p.id;
  return true;
end $$;
revoke execute on function public.stage3_settle(uuid) from public, anon, authenticated;
grant execute on function public.stage3_settle(uuid) to service_role;

-- The administrator confirms that payment review was handled externally. This does not
-- accept the payment, reject/issue the prescription, clear the ledger, or send a notice.
create function public.stage3_close_rx_review(p_id uuid, p_actor uuid) returns boolean
language plpgsql security invoker set search_path = public as $$
begin
  update public.prescription_renewal_requests set status='card_closed',updated_at=now()
    where id=p_id and payment_method='card' and status='card_review';
  if not found then return false; end if;
  insert into public.audit_log(actor_id,actor_type,action,entity_type,entity_id,metadata)
    values(p_actor,'user','prescription_payment_review_closed','prescription_renewal_request',p_id,'{}');
  return true;
end $$;
revoke execute on function public.stage3_close_rx_review(uuid,uuid) from public, anon, authenticated;
grant execute on function public.stage3_close_rx_review(uuid,uuid) to service_role;

-- Called only with successful cashier ids from a fresh authenticated lookup. The accepted
-- payment remains final; later transactions are a warning for manual review/refund.
create function public.stage3_flag_duplicate(p_pay uuid, p_cashiers text[])
returns void language plpgsql security invoker set search_path = public as $$
begin
  update public.payment_links l set review_reason=coalesce(l.review_reason,'duplicate'),
    extra_cashiers=array(select distinct x from unnest(l.extra_cashiers||p_cashiers) x
      where x ~ '^[0-9]{1,20}$' and x <> p.upay_cashierid order by x limit 20)
  from public.upay_payments p
  where p.id=p_pay and p.target_id=l.id and l.upay_payment_id=p.id
    and p.purpose in ('payment_link','prescription_renewal') and p.status='paid'
    and exists (select 1 from unnest(p_cashiers) x where x ~ '^[0-9]{1,20}$' and x <> p.upay_cashierid);
end $$;
revoke execute on function public.stage3_flag_duplicate(uuid,text[]) from public, anon, authenticated;
grant execute on function public.stage3_flag_duplicate(uuid,text[]) to service_role;

create function public.stage3_redact_links(p_checked uuid[], p_verified_after timestamptz) returns void
language plpgsql security invoker set search_path = public as $$
declare candidate record;
begin
  update public.prescription_renewal_requests r set status='card_expired',updated_at=now()
  where r.payment_method='card' and r.status='uploading' and r.updated_at < now() - interval '1 hour';
  for candidate in
    select l.id, l.prescription_id, l.upay_payment_id from public.payment_links l
    where l.paid_at is null and l.review_reason is null and l.redacted_at is null
      and (
        (l.prescription_id is not null and l.expires_at <= now() and exists (
          select 1 from public.prescription_renewal_requests r where r.id=l.prescription_id and r.status='awaiting_card'))
        or (l.prescription_id is null and l.created_at < now() - interval '30 days'
          and (l.upay_payment_id is null or l.upay_payment_id=any(p_checked)))
      )
    order by l.created_at limit 100 for update skip locked
  loop
    if candidate.upay_payment_id is not null then
      perform 1 from public.upay_payments p where p.id=candidate.upay_payment_id and p.target_id=candidate.id
        and p.status in ('created','failed') and (candidate.prescription_id is not null
          or (p.last_verify_at >= p_verified_after and p.raw_lookup -> 'decision' ->> 'reason' in ('no_transaction','declined')))
        for update;
      if not found then continue; end if;
    end if;
    if candidate.prescription_id is not null then
      update public.prescription_renewal_requests set status='card_expired',updated_at=now()
      where id=candidate.prescription_id and status='awaiting_card';
    else
      update public.payment_links set name=null,child_name=null,phone=null,note=null,redacted_at=now() where id=candidate.id;
    end if;
  end loop;
end $$;
revoke execute on function public.stage3_redact_links(uuid[],timestamptz) from public, anon, authenticated;
grant execute on function public.stage3_redact_links(uuid[],timestamptz) to service_role;

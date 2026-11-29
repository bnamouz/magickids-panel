-- UPAY stage 2: card payment for ADHD booking prepayments (parents). NOT applied automatically; apply only after approval.
--
-- A card request is created as 'awaiting_card' (hidden from the admin queue, no booking token, no messages). It becomes
-- 'approved' (booking token + WhatsApp) only after the server verified the payment at UPAY, or 'card_review' when UPAY
-- reports a payment that does not match (a person decides). Unfinished attempts become 'card_expired' (hidden).
-- Bank transfer / Bit rows are unchanged: they still require a proof file.

alter table public.adhd_payment_requests drop constraint if exists adhd_payment_requests_payment_method_check;
alter table public.adhd_payment_requests add constraint adhd_payment_requests_payment_method_check
  check (payment_method in ('bank','bit','card'));

alter table public.adhd_payment_requests drop constraint if exists adhd_payment_requests_status_check;
alter table public.adhd_payment_requests add constraint adhd_payment_requests_status_check
  check (status in ('uploading','pending','approved','rejected','booked','awaiting_card','card_review','card_expired'));

alter table public.adhd_payment_requests alter column proof_path drop not null;
alter table public.adhd_payment_requests alter column proof_type drop not null;

alter table public.adhd_payment_requests
  add column if not exists upay_payment_id uuid unique references public.upay_payments(id) on delete restrict,
  add column if not exists card_pair_hash text check (card_pair_hash is null or card_pair_hash ~ '^[0-9a-f]{64}$'),
  add column if not exists card_approved_at timestamptz,
  add column if not exists card_notify_state text check (card_notify_state is null or card_notify_state in ('pending','accepted','failed','unknown','not_configured','unavailable')),
  add column if not exists card_notify_claimed_at timestamptz,
  -- Outbox of the approval WhatsApp: a stable notification id (clinic_notifications.id) and, only while the send is
  -- still pending, the booking token sealed with AES-256-GCM (key derived from BOOKING_HASH_SECRET) so a crashed send
  -- is resumed with the same id and the same link. Cleared as soon as the send reached a final state.
  add column if not exists card_notify_id text check (card_notify_id is null or card_notify_id ~ '^adhd-pay:[0-9a-f-]{36}:approved:[0-9a-f]{8}$'),
  add column if not exists card_notify_token text check (card_notify_token is null or (length(card_notify_token) <= 200 and card_notify_token like 'v1.%'));

-- Personal booking links expire 14 days after they were issued (null = issued before this change: never expires).
alter table public.adhd_payment_requests
  add column if not exists booking_token_expires_at timestamptz,
  -- Retention: when the personal fields of an abandoned, unpaid card attempt were blanked.
  add column if not exists card_redacted_at timestamptz,
  add column if not exists card_retention_checked_at timestamptz;

-- Retention blanks child name, child ID, parent name and phone to '' on abandoned card attempts. The original column
-- checks are replaced by the same rules plus "or blanked by retention" (only possible on such a redacted card row).
do $$
declare c record;
begin
  for c in select conname from pg_constraint
    where conrelid = 'public.adhd_payment_requests'::regclass and contype = 'c'
      and conname in ('adhd_payment_requests_child_name_check','adhd_payment_requests_child_id_check',
                      'adhd_payment_requests_parent_name_check','adhd_payment_requests_phone_check')
  loop
    execute format('alter table public.adhd_payment_requests drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.adhd_payment_requests
  add constraint adhd_payment_requests_child_name_check check (length(child_name) between 2 and 100 or (card_redacted_at is not null and child_name = '')),
  add constraint adhd_payment_requests_child_id_check check (child_id ~ '^[0-9]{9}$' or (card_redacted_at is not null and child_id = '')),
  add constraint adhd_payment_requests_parent_name_check check (length(parent_name) between 2 and 100 or (card_redacted_at is not null and parent_name = '')),
  add constraint adhd_payment_requests_phone_check check (phone ~ '^\+[1-9][0-9]{6,14}$' or (card_redacted_at is not null and phone = ''));
-- Only unpaid card attempts are ever redacted; a payment arriving later can only send it to staff review (or rejection).
alter table public.adhd_payment_requests add constraint adhd_payment_requests_card_redacted check (
  card_redacted_at is null or (payment_method = 'card' and status in ('card_expired','card_review','rejected') and booking_token_hash is null)
);
create index if not exists adhd_payment_requests_card_retention on public.adhd_payment_requests (card_retention_checked_at nulls first, updated_at)
  where status = 'card_expired' and card_redacted_at is null;

-- Proof files belong to bank/Bit only; card rows never carry one.
alter table public.adhd_payment_requests add constraint adhd_payment_requests_proof_by_method check (
  (payment_method = 'card' and proof_path is null and proof_type is null)
  or (payment_method <> 'card' and proof_path is not null and proof_type is not null)
);
-- Card-only statuses only on card rows; manual-review 'pending' / 'uploading' never on card rows.
alter table public.adhd_payment_requests add constraint adhd_payment_requests_card_status check (
  (payment_method = 'card' and status in ('awaiting_card','card_review','card_expired','approved','booked','rejected'))
  or (payment_method <> 'card' and status in ('uploading','pending','approved','rejected','booked'))
);
-- A card row past the attempt stage is always linked to exactly one UPAY payment, with a server-computed amount.
alter table public.adhd_payment_requests add constraint adhd_payment_requests_card_linked check (
  payment_method <> 'card' or status in ('awaiting_card','card_expired') or (upay_payment_id is not null and amount_ils is not null)
);

-- The sealed token only exists while the send is pending.
alter table public.adhd_payment_requests add constraint adhd_payment_requests_card_notify_token check (
  card_notify_token is null or (card_notify_state = 'pending' and card_notify_id is not null)
);
-- At most one unpaid card attempt per parent phone + child: concurrent submits get the same checkout.
create unique index if not exists adhd_payment_requests_card_open_pair on public.adhd_payment_requests (card_pair_hash)
  where status = 'awaiting_card';
create index if not exists adhd_payment_requests_card_notify_pending on public.adhd_payment_requests (card_notify_claimed_at)
  where card_notify_state = 'pending';

create index if not exists adhd_payment_requests_card_rate on public.adhd_payment_requests (payment_method, created_at) where payment_method = 'card';
create index if not exists adhd_payment_requests_card_pair on public.adhd_payment_requests (card_pair_hash, created_at) where card_pair_hash is not null;

-- One UPAY payment per ADHD request: a payment can never be credited to a second request.
create unique index if not exists upay_payments_adhd_target_unique on public.upay_payments (target_id) where purpose = 'adhd_payment';
create index if not exists upay_payments_open_idx on public.upay_payments (purpose, status, created_at) where status in ('created','failed');

-- Reconciler bookkeeping on the UPAY row: when its ADHD request reached a final state (approved / review), and when the
-- reconciler last tried to settle it (fair rotation, oldest attempt first). Only unsettled paid/mismatch rows are scanned.
alter table public.upay_payments
  add column if not exists target_settled_at timestamptz,
  add column if not exists settle_checked_at timestamptz;
create index if not exists upay_payments_unsettled_idx on public.upay_payments (settle_checked_at nulls first, created_at)
  where purpose = 'adhd_payment' and status in ('paid','mismatch') and target_settled_at is null;
create index if not exists upay_payments_open_verify_idx on public.upay_payments (last_verify_at nulls first, created_at)
  where purpose = 'adhd_payment' and status in ('created','failed');

-- Ingress budget for the public card endpoint: fixed-window counters, separate from payment rows, taken atomically
-- before any checkout is read or written. Buckets are HMACs (IP, phone, child, phone+child) or 'global'; no raw PII.
create table if not exists public.card_ingress_hits (
  bucket text not null check (bucket = 'global' or bucket ~ '^[a-z]+:[0-9a-f]{64}$'),
  window_s integer not null check (window_s > 0),
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket, window_s, window_start)
);
alter table public.card_ingress_hits enable row level security;
revoke all on public.card_ingress_hits from public, anon, authenticated;
grant all on public.card_ingress_hits to service_role;

-- Takes one hit from each bucket in order; stops at the first bucket that is over its limit (later buckets, such as the
-- global one, are not charged for a caller that is already blocked). Returns the name of the blocking bucket, or null.
create or replace function public.card_ingress_take(p_buckets text[], p_windows integer[], p_limits integer[])
returns text language plpgsql security invoker set search_path = public as $$
declare i integer; n integer; ws timestamptz;
begin
  if coalesce(array_length(p_buckets, 1), 0) = 0 or array_length(p_buckets, 1) <> array_length(p_windows, 1)
     or array_length(p_buckets, 1) <> array_length(p_limits, 1) or array_length(p_buckets, 1) > 16 then
    raise exception 'card_ingress_take: bad arguments';
  end if;
  for i in 1 .. array_length(p_buckets, 1) loop
    ws := to_timestamp(floor(extract(epoch from now()) / p_windows[i]) * p_windows[i]);
    insert into public.card_ingress_hits as h (bucket, window_s, window_start, hits) values (p_buckets[i], p_windows[i], ws, 1)
      on conflict (bucket, window_s, window_start) do update set hits = h.hits + 1
      returning hits into n;
    if n > p_limits[i] then return p_buckets[i]; end if;
  end loop;
  return null;
end $$;
revoke all on function public.card_ingress_take(text[], integer[], integer[]) from public, anon, authenticated;
grant execute on function public.card_ingress_take(text[], integer[], integer[]) to service_role;

-- One reconciler run at a time across all servers (the scheduler is not the only guard).
create table if not exists public.upay_cron_leases (
  name text primary key check (name ~ '^[a-z-]{1,40}$'),
  holder uuid,
  expires_at timestamptz not null default '-infinity'
);
alter table public.upay_cron_leases enable row level security;
revoke all on public.upay_cron_leases from public, anon, authenticated;
grant all on public.upay_cron_leases to service_role;
insert into public.upay_cron_leases (name) values ('upay-reconcile') on conflict (name) do nothing;

-- Retention: blanks unpaid card attempts that expired before p_cutoff, in one transaction. The caller passes the UPAY
-- rows it has just looked up (p_verified_after = start of that run). Each request row is locked, then its UPAY row is
-- locked FOR UPDATE and re-read: it must still be linked both ways, still 'created'/'failed', and its last lookup
-- (from this run) must have found no transaction or only declined ones. A mark-paid update (which only changes rows
-- still 'created'/'failed') therefore either commits first (the row is skipped) or waits until the blanking commits.
create or replace function public.card_redact_expired(p_cutoff timestamptz, p_pay_ids uuid[], p_verified_after timestamptz)
returns integer language plpgsql security invoker set search_path = public as $$
declare r record; n integer := 0;
begin
  if p_cutoff is null or p_verified_after is null or p_pay_ids is null or coalesce(array_length(p_pay_ids, 1), 0) > 100 then
    raise exception 'card_redact_expired: bad arguments';
  end if;
  for r in
    select q.id, q.upay_payment_id from public.adhd_payment_requests q
     where q.upay_payment_id = any(p_pay_ids) and q.payment_method = 'card' and q.status = 'card_expired'
       and q.card_redacted_at is null and q.booking_token_hash is null and q.updated_at < p_cutoff
     order by q.updated_at
     for update skip locked
  loop
    perform 1 from public.upay_payments u
     where u.id = r.upay_payment_id and u.target_id = r.id and u.purpose = 'adhd_payment' and u.status in ('created','failed')
       and u.last_verify_at >= p_verified_after and u.raw_lookup -> 'decision' ->> 'reason' in ('no_transaction','declined')
     for update;
    if found then
      update public.adhd_payment_requests
         set child_name = '', child_id = '', parent_name = '', phone = '', card_pair_hash = null, card_redacted_at = now()
       where id = r.id;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;
revoke all on function public.card_redact_expired(timestamptz, uuid[], timestamptz) from public, anon, authenticated;
grant execute on function public.card_redact_expired(timestamptz, uuid[], timestamptz) to service_role;

-- RLS unchanged on the existing tables: both stay service-role only.

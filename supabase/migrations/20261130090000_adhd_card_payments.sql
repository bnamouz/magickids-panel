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
  add column if not exists card_notify_claimed_at timestamptz;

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

create index if not exists adhd_payment_requests_card_rate on public.adhd_payment_requests (payment_method, created_at) where payment_method = 'card';
create index if not exists adhd_payment_requests_card_pair on public.adhd_payment_requests (card_pair_hash, created_at) where card_pair_hash is not null;

-- One UPAY payment per ADHD request: a payment can never be credited to a second request.
create unique index if not exists upay_payments_adhd_target_unique on public.upay_payments (target_id) where purpose = 'adhd_payment';
create index if not exists upay_payments_open_idx on public.upay_payments (purpose, status, created_at) where status in ('created','failed');

-- RLS unchanged: both tables stay service-role only.

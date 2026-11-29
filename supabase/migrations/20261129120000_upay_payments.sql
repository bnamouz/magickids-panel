-- UPAY card payments, phase 1: one row per hosted-page payment attempt. Service role only (no RLS policies).
-- A row becomes 'paid' only after an authenticated server-side lookup at UPAY; return/IPN callbacks are stored as triggers.
-- raw_* columns hold sanitized data only: no API key, no session, no card data beyond the last 4 digits.
create table if not exists public.upay_payments (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique check (reference ~ '^MK-[A-Z2-7]{10}$'),
  purpose text not null check (purpose in ('test','adhd_payment','prescription_renewal')),
  target_id uuid,
  expected_amount numeric(10,2) not null check (expected_amount > 0),
  currency text not null default 'NIS' check (currency = 'NIS'),
  status text not null default 'created' check (status in ('created','paid','failed','mismatch')),
  upay_cashierid text unique check (upay_cashierid is null or upay_cashierid ~ '^[0-9]{1,20}$'),
  upay_transfer_status text check (upay_transfer_status is null or length(upay_transfer_status) <= 10),
  raw_return jsonb,
  raw_ipn jsonb,
  raw_lookup jsonb,
  verify_attempts integer not null default 0 check (verify_attempts >= 0),
  last_verify_at timestamptz,
  verified_at timestamptz,
  paid_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- A paid row always carries the UPAY transaction that paid it.
  constraint upay_payments_paid_has_cashier check (status <> 'paid' or (upay_cashierid is not null and paid_at is not null))
);

create index if not exists upay_payments_purpose_created_idx on public.upay_payments (purpose, created_at desc);
create index if not exists upay_payments_target_idx on public.upay_payments (target_id) where target_id is not null;

alter table public.upay_payments enable row level security;
-- No policies on purpose: only the server (service role) reads and writes this table.
revoke all on table public.upay_payments from anon, authenticated;
-- Explicit service-role access so it does not depend on default privileges.
grant select, insert, update, delete on table public.upay_payments to service_role;

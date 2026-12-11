-- Nour: inbound blocklist for repeated spam / silent calls.
--
-- /api/nour/twiml-gate rejects any caller listed here before the call reaches
-- ElevenLabs (no agent minutes, no call log, no WhatsApp summary).
-- Same shape as public.nour_vip_list. Rows are added by staff only; this
-- migration inserts no numbers. Candidates: supabase/queries/nour_spam_candidates.sql
-- Safe to run more than once.

create table if not exists public.nour_block_list (
  id uuid primary key default gen_random_uuid(),
  phone_e164 text not null unique check (phone_e164 ~ '^\+[0-9]{7,15}$'),
  reason text,
  added_by text,
  added_at timestamptz not null default now(),
  -- null = blocked until removed; otherwise the block lapses at this time.
  expires_at timestamptz
);

alter table public.nour_block_list enable row level security;
revoke all on public.nour_block_list from anon;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'nour_block_list' and policyname = 'service_role_all_nour_block') then
    create policy "service_role_all_nour_block" on public.nour_block_list as permissive for all to public
      using ((auth.role() = 'service_role'::text));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'nour_block_list' and policyname = 'staff_all_nour_block') then
    create policy "staff_all_nour_block" on public.nour_block_list as permissive for all to authenticated
      using (is_clinic_staff())
      with check (is_clinic_staff());
  end if;
end
$$;

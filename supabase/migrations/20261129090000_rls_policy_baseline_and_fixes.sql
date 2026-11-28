-- Row level security: policy baseline and three access fixes.
--
-- Part 1 records every policy that already exists in the production database
-- (most were created before this migrations folder existed, so they lived only
-- in the database). Each one is created only when it is missing, so on the
-- production database Part 1 changes nothing.
--
-- Part 2 closes three gaps:
--   1. public.nour_calls / public.nour_vip_list were open to ANY signed-in
--      account. They are now limited to active clinic staff (is_clinic_staff()).
--   2. public.marhaba_sales_dashboard ran with its owner's rights and was granted
--      to anon and authenticated. It now runs with the caller's rights and is no
--      longer granted to those two roles.
--   3. storage bucket "reels": anonymous upload is removed. The bucket stays
--      public, so existing file URLs keep working.
--
-- The app reads and writes all of these through the server (service role), which
-- is not subject to row level security, so no application code changes.
-- Safe to run more than once.

-- ---------------------------------------------------------------------------
-- Part 1: baseline of existing policies (create only when missing)
-- ---------------------------------------------------------------------------

create function pg_temp.ensure_policy(p_schema text, p_table text, p_name text, p_ddl text)
returns void language plpgsql as $fn$
begin
  if to_regclass(format('%I.%I', p_schema, p_table)) is null then
    raise notice 'ensure_policy: table %.% does not exist, skipping policy %', p_schema, p_table, p_name;
    return;
  end if;
  if exists (select 1 from pg_policies where schemaname = p_schema and tablename = p_table and policyname = p_name) then
    return;
  end if;
  execute p_ddl;
end
$fn$;

-- public.appointments
select pg_temp.ensure_policy('public', 'appointments', 'staff_full_access_appointments', $ddl$
  create policy "staff_full_access_appointments" on public.appointments as permissive for all to authenticated
    using (is_clinic_staff())
    with check (is_clinic_staff())
$ddl$);

-- public.audit_log
select pg_temp.ensure_policy('public', 'audit_log', 'staff_read_audit', $ddl$
  create policy "staff_read_audit" on public.audit_log as permissive for select to authenticated
    using (is_clinic_staff())
$ddl$);

-- public.availability_slots
select pg_temp.ensure_policy('public', 'availability_slots', 'staff_full_access_slots', $ddl$
  create policy "staff_full_access_slots" on public.availability_slots as permissive for all to authenticated
    using (is_clinic_staff())
$ddl$);

-- public.clinical_notes
select pg_temp.ensure_policy('public', 'clinical_notes', 'clinical_notes_staff_all', $ddl$
  create policy "clinical_notes_staff_all" on public.clinical_notes as permissive for all to authenticated
    using (is_clinic_staff())
    with check (is_clinic_staff())
$ddl$);

-- public.intake_sessions
select pg_temp.ensure_policy('public', 'intake_sessions', 'parent_read_own_session', $ddl$
  create policy "parent_read_own_session" on public.intake_sessions as permissive for select to public
    using (((parent_token = current_parent_token()) AND (parent_token_expires_at > now())))
$ddl$);

select pg_temp.ensure_policy('public', 'intake_sessions', 'parent_update_own_session', $ddl$
  create policy "parent_update_own_session" on public.intake_sessions as permissive for update to public
    using (((parent_token = current_parent_token()) AND (parent_token_expires_at > now())))
$ddl$);

select pg_temp.ensure_policy('public', 'intake_sessions', 'staff_full_access_sessions', $ddl$
  create policy "staff_full_access_sessions" on public.intake_sessions as permissive for all to authenticated
    using (is_clinic_staff())
    with check (is_clinic_staff())
$ddl$);

-- public.integration_credentials
select pg_temp.ensure_policy('public', 'integration_credentials', 'service_role only', $ddl$
  create policy "service_role only" on public.integration_credentials as permissive for all to service_role
    using (true)
    with check (true)
$ddl$);

-- public.marhaba_calls
select pg_temp.ensure_policy('public', 'marhaba_calls', 'service_role_all', $ddl$
  create policy "service_role_all" on public.marhaba_calls as permissive for all to service_role
    using (true)
    with check (true)
$ddl$);

-- public.moxo_tests
select pg_temp.ensure_policy('public', 'moxo_tests', 'staff_full_access_moxo', $ddl$
  create policy "staff_full_access_moxo" on public.moxo_tests as permissive for all to authenticated
    using (is_clinic_staff())
    with check (is_clinic_staff())
$ddl$);

-- public.notifications
select pg_temp.ensure_policy('public', 'notifications', 'staff_read_notifications', $ddl$
  create policy "staff_read_notifications" on public.notifications as permissive for select to authenticated
    using (is_clinic_staff())
$ddl$);

-- public.nour_calls
select pg_temp.ensure_policy('public', 'nour_calls', 'service_role_all_nour_calls', $ddl$
  create policy "service_role_all_nour_calls" on public.nour_calls as permissive for all to public
    using ((auth.role() = 'service_role'::text))
$ddl$);

-- public.nour_contacts_cache
select pg_temp.ensure_policy('public', 'nour_contacts_cache', 'service_role_all_nour_contacts', $ddl$
  create policy "service_role_all_nour_contacts" on public.nour_contacts_cache as permissive for all to public
    using ((auth.role() = 'service_role'::text))
$ddl$);

-- public.nour_vip_list
select pg_temp.ensure_policy('public', 'nour_vip_list', 'service_role_all_nour_vip', $ddl$
  create policy "service_role_all_nour_vip" on public.nour_vip_list as permissive for all to public
    using ((auth.role() = 'service_role'::text))
$ddl$);

-- public.parents
select pg_temp.ensure_policy('public', 'parents', 'staff_full_access_parents', $ddl$
  create policy "staff_full_access_parents" on public.parents as permissive for all to authenticated
    using (is_clinic_staff())
    with check (is_clinic_staff())
$ddl$);

-- public.patients
select pg_temp.ensure_policy('public', 'patients', 'staff_full_access_patients', $ddl$
  create policy "staff_full_access_patients" on public.patients as permissive for all to authenticated
    using (is_clinic_staff())
    with check (is_clinic_staff())
$ddl$);

-- public.questionnaires
select pg_temp.ensure_policy('public', 'questionnaires', 'parent_read_own_quest', $ddl$
  create policy "parent_read_own_quest" on public.questionnaires as permissive for select to public
    using (((session_id IN ( SELECT intake_sessions.id
   FROM intake_sessions
  WHERE (intake_sessions.parent_token = current_parent_token()))) AND (respondent = 'parent'::respondent_enum)))
$ddl$);

select pg_temp.ensure_policy('public', 'questionnaires', 'parent_write_own_quest', $ddl$
  create policy "parent_write_own_quest" on public.questionnaires as permissive for insert to public
    with check (((session_id IN ( SELECT intake_sessions.id
   FROM intake_sessions
  WHERE (intake_sessions.parent_token = current_parent_token()))) AND (respondent = 'parent'::respondent_enum)))
$ddl$);

select pg_temp.ensure_policy('public', 'questionnaires', 'staff_full_access_quest', $ddl$
  create policy "staff_full_access_quest" on public.questionnaires as permissive for all to authenticated
    using (is_clinic_staff())
    with check (is_clinic_staff())
$ddl$);

select pg_temp.ensure_policy('public', 'questionnaires', 'teacher_write_own_quest', $ddl$
  create policy "teacher_write_own_quest" on public.questionnaires as permissive for insert to public
    with check (((session_id IN ( SELECT intake_sessions.id
   FROM intake_sessions
  WHERE ((intake_sessions.teacher_token = current_teacher_token()) AND (intake_sessions.teacher_token_expires_at > now())))) AND (respondent = 'teacher'::respondent_enum) AND (type = 'vanderbilt_teacher'::questionnaire_type_enum)))
$ddl$);

-- public.reports
select pg_temp.ensure_policy('public', 'reports', 'staff_full_access_reports', $ddl$
  create policy "staff_full_access_reports" on public.reports as permissive for all to authenticated
    using (is_clinic_staff())
    with check (is_clinic_staff())
$ddl$);

-- public.scores
select pg_temp.ensure_policy('public', 'scores', 'staff_full_access_scores', $ddl$
  create policy "staff_full_access_scores" on public.scores as permissive for all to authenticated
    using (is_clinic_staff())
    with check (is_clinic_staff())
$ddl$);

-- public.users
select pg_temp.ensure_policy('public', 'users', 'users_read_own', $ddl$
  create policy "users_read_own" on public.users as permissive for select to authenticated
    using ((auth.uid() = id))
$ddl$);

-- public.voice_calls
select pg_temp.ensure_policy('public', 'voice_calls', 'service_write_voice_calls', $ddl$
  create policy "service_write_voice_calls" on public.voice_calls as permissive for all to public
    using ((auth.role() = 'service_role'::text))
    with check ((auth.role() = 'service_role'::text))
$ddl$);

select pg_temp.ensure_policy('public', 'voice_calls', 'staff_read_voice_calls', $ddl$
  create policy "staff_read_voice_calls" on public.voice_calls as permissive for select to public
    using ((EXISTS ( SELECT 1
   FROM users
  WHERE (users.id = auth.uid()))))
$ddl$);

-- storage.objects
select pg_temp.ensure_policy('storage', 'objects', 'public_read_reels', $ddl$
  create policy "public_read_reels" on storage.objects as permissive for select to anon
    using ((bucket_id = 'reels'::text))
$ddl$);

select pg_temp.ensure_policy('storage', 'objects', 'staff_read_reports', $ddl$
  create policy "staff_read_reports" on storage.objects as permissive for select to authenticated
    using (((bucket_id = 'reports'::text) AND (EXISTS ( SELECT 1
   FROM users
  WHERE ((users.auth_user_id = auth.uid()) AND (users.is_active = true))))))
$ddl$);

select pg_temp.ensure_policy('storage', 'objects', 'staff_upload_reports', $ddl$
  create policy "staff_upload_reports" on storage.objects as permissive for insert to authenticated
    with check (((bucket_id = 'reports'::text) AND (EXISTS ( SELECT 1
   FROM users
  WHERE ((users.auth_user_id = auth.uid()) AND (users.is_active = true))))))
$ddl$);

drop function pg_temp.ensure_policy(text, text, text, text);

-- ---------------------------------------------------------------------------
-- Part 2: fixes
-- ---------------------------------------------------------------------------

-- 2.1 Nour call log and VIP list: clinic staff only (was: any signed-in account).
drop policy if exists "authenticated_read_nour_calls" on public.nour_calls;
drop policy if exists "staff_read_nour_calls" on public.nour_calls;
create policy "staff_read_nour_calls" on public.nour_calls
  for select to authenticated
  using (public.is_clinic_staff());

drop policy if exists "authenticated_all_nour_vip" on public.nour_vip_list;
drop policy if exists "staff_all_nour_vip" on public.nour_vip_list;
create policy "staff_all_nour_vip" on public.nour_vip_list
  for all to authenticated
  using (public.is_clinic_staff())
  with check (public.is_clinic_staff());

-- 2.2 Marhaba sales summary view: caller's rights, server only.
alter view public.marhaba_sales_dashboard set (security_invoker = true);
revoke all on public.marhaba_sales_dashboard from anon, authenticated;

-- 2.3 "reels" bucket: no anonymous upload. Public read of the bucket is unchanged.
drop policy if exists "anon_upload_reels" on storage.objects;

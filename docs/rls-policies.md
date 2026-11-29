# Row level security (RLS) policies

State of the production database after migration `20261129090000_rls_policy_baseline_and_fixes.sql`.
The policy definitions themselves live in that migration; this page is the readable summary.

## How access works

- RLS is enabled on every table in `public` (53 tables) and on the storage tables.
- The app reads and writes through the server with the service role (`getSupabaseAdmin()`), which is not subject to RLS. Staff identity is checked in the app (`getCurrentStaff()`).
- Policies below only matter for direct API access with the public key or a signed-in account.
- A table with RLS enabled and no policy is closed to direct access. That is intended for the tables in the last section.
- `is_clinic_staff()` is true when `users.auth_user_id = auth.uid()` and `users.is_active`.

## Policies (30)

| Table | Policy | Command | Role | Who gets access | USING | WITH CHECK |
|---|---|---|---|---|---|---|
| public.appointments | staff_full_access_appointments | ALL | authenticated | Active clinic staff | `is_clinic_staff()` | `is_clinic_staff()` |
| public.audit_log | staff_read_audit | SELECT | authenticated | Active clinic staff | `is_clinic_staff()` |  |
| public.availability_slots | staff_full_access_slots | ALL | authenticated | Active clinic staff | `is_clinic_staff()` |  |
| public.clinical_notes | clinical_notes_staff_all | ALL | authenticated | Active clinic staff | `is_clinic_staff()` | `is_clinic_staff()` |
| public.intake_sessions | parent_read_own_session | SELECT | public | Parent holding the case link | `((parent_token = current_parent_token()) AND (parent_token_expires_at > now()))` |  |
| public.intake_sessions | parent_update_own_session | UPDATE | public | Parent holding the case link | `((parent_token = current_parent_token()) AND (parent_token_expires_at > now()))` |  |
| public.intake_sessions | staff_full_access_sessions | ALL | authenticated | Active clinic staff | `is_clinic_staff()` | `is_clinic_staff()` |
| public.integration_credentials | service_role only | ALL | service_role | Server (service role) | `true` | `true` |
| public.marhaba_calls | service_role_all | ALL | service_role | Server (service role) | `true` | `true` |
| public.moxo_tests | staff_full_access_moxo | ALL | authenticated | Active clinic staff | `is_clinic_staff()` | `is_clinic_staff()` |
| public.notifications | staff_read_notifications | SELECT | authenticated | Active clinic staff | `is_clinic_staff()` |  |
| public.nour_calls | service_role_all_nour_calls | ALL | public | Server (service role) | `(auth.role() = 'service_role'::text)` |  |
| public.nour_calls | staff_read_nour_calls | SELECT | authenticated | Active clinic staff | `is_clinic_staff()` |  |
| public.nour_contacts_cache | service_role_all_nour_contacts | ALL | public | Server (service role) | `(auth.role() = 'service_role'::text)` |  |
| public.nour_vip_list | service_role_all_nour_vip | ALL | public | Server (service role) | `(auth.role() = 'service_role'::text)` |  |
| public.nour_vip_list | staff_all_nour_vip | ALL | authenticated | Active clinic staff | `is_clinic_staff()` | `is_clinic_staff()` |
| public.parents | staff_full_access_parents | ALL | authenticated | Active clinic staff | `is_clinic_staff()` | `is_clinic_staff()` |
| public.patients | staff_full_access_patients | ALL | authenticated | Active clinic staff | `is_clinic_staff()` | `is_clinic_staff()` |
| public.questionnaires | parent_read_own_quest | SELECT | public | Parent holding the case link | `((session_id IN ( SELECT intake_sessions.id FROM intake_sessions WHERE (intake_sessions.parent_token = current_parent_token()))) AND (respondent = 'parent'::respondent_enum))` |  |
| public.questionnaires | parent_write_own_quest | INSERT | public | Parent holding the case link |  | `((session_id IN ( SELECT intake_sessions.id FROM intake_sessions WHERE (intake_sessions.parent_token = current_parent_token()))) AND (respondent = 'parent'::respondent_enum))` |
| public.questionnaires | staff_full_access_quest | ALL | authenticated | Active clinic staff | `is_clinic_staff()` | `is_clinic_staff()` |
| public.questionnaires | teacher_write_own_quest | INSERT | public | Teacher holding the teacher link |  | `((session_id IN ( SELECT intake_sessions.id FROM intake_sessions WHERE ((intake_sessions.teacher_token = current_teacher_token()) AND (intake_sessions.teacher_token_expires_at > now())))) AND (respondent = 'teacher'::respondent_enum) AND (type = 'vanderbilt_teacher'::questionnaire_type_enum))` |
| public.reports | staff_full_access_reports | ALL | authenticated | Active clinic staff | `is_clinic_staff()` | `is_clinic_staff()` |
| public.scores | staff_full_access_scores | ALL | authenticated | Active clinic staff | `is_clinic_staff()` | `is_clinic_staff()` |
| public.users | users_read_own | SELECT | authenticated | Signed-in account whose id equals users.id (see note) | `(auth.uid() = id)` |  |
| public.voice_calls | service_write_voice_calls | ALL | public | Server (service role) | `(auth.role() = 'service_role'::text)` | `(auth.role() = 'service_role'::text)` |
| public.voice_calls | staff_read_voice_calls | SELECT | public | Signed-in account whose id equals users.id (see note) | `(EXISTS ( SELECT 1 FROM users WHERE (users.id = auth.uid())))` |  |
| storage.objects | public_read_reels | SELECT | anon | Anyone | `(bucket_id = 'reels'::text)` |  |
| storage.objects | staff_read_reports | SELECT | authenticated | Active clinic staff | `((bucket_id = 'reports'::text) AND (EXISTS ( SELECT 1 FROM users WHERE ((users.auth_user_id = auth.uid()) AND (users.is_active = true)))))` |  |
| storage.objects | staff_upload_reports | INSERT | authenticated | Active clinic staff |  | `((bucket_id = 'reports'::text) AND (EXISTS ( SELECT 1 FROM users WHERE ((users.auth_user_id = auth.uid()) AND (users.is_active = true)))))` |

Notes:

- `voice_calls.staff_read_voice_calls` and `users.users_read_own` compare `auth.uid()` with `users.id`, while staff rows are linked through `users.auth_user_id`. In practice they match no one; the app reads both tables through the server. They are recorded as they are and were not changed.
- The service-role policies are redundant (the service role bypasses RLS) and are kept as documentation of intent.

## Storage buckets

| Bucket | Public | Direct access |
|---|---|---|
| adhd-payments | no | None. Server only (signed URLs). |
| clinic-gallery | no | None. Server only (signed URLs). |
| development-private | no | None. Server only (signed URLs). |
| maccabi-outbox | no | None. Server only (signed URLs). |
| reels | yes | Public read. Upload only through the server. |
| reports | no | Active clinic staff: read and upload. Everything else through the server. |

## Server-only tables (RLS enabled, no policy) (34)

`abroad_pricing`, `abroad_requests`, `adhd_clinical_assessments`, `adhd_payment_requests`, `calendar_sync_health`, `case_deletion_jobs`, `class_interests`, `clinic_day_overrides`, `clinic_gallery`, `clinic_notifications`, `clinic_patients`, `clinic_reviews`, `clinical_note_revisions`, `dashboard_case_archive`, `development_documents`, `development_referrals`, `institute_wa_chats`, `institute_wa_messages`, `maccabi_commitments`, `marhaba_demos`, `marhaba_leads`, `moxo_requests`, `pediatrics_doctor_requests`, `prescription_renewal_attempts`, `prescription_renewal_requests`, `recruitment_candidates`, `site_events`, `therapist_booking_profiles`, `therapist_booking_requests`, `therapists`, `treatment_request_changes`, `treatment_requests`, `treatment_worker_state`, `website_bookings`

## Views

- `marhaba_sales_dashboard`: runs with the caller's rights (`security_invoker`), not granted to `anon` or `authenticated`.
- `leads_feed`: granted to the server only.
- `staff_users`, `v_active_sessions`, `v_calendar_reservations`, `v_stuck_sessions`, `v_today_appointments`: run with the caller's rights.

## Who can get an account

A `before insert` trigger on `auth.users` (`public.block_non_staff_signup`, migration `20261129093000`) refuses to create an auth account unless the email already belongs to an active row in `staff_users`. It applies to every way of creating a user: sign-up, magic link, invite, and the dashboard.

To add a staff member, insert them into `staff_users` first, then create or invite the auth account. A refused sign-up shows up in Supabase Auth as "Database error saving new user".

The dashboard setting that allows new sign-ups is separate and was still on when the trigger was added.

## Changing policies

Add a new migration under `supabase/migrations` and update this page. Do not edit policies in the Supabase dashboard, so the database and the code stay the same.

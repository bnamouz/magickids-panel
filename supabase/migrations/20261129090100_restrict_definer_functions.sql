-- Two helper functions run with their owner's rights (SECURITY DEFINER) and do
-- not check who is calling. Any signed-in account could call them through the
-- API with a case id:
--   generate_teacher_link  - replaces the teacher link of a case
--   get_session_summary    - returns the child's name and questionnaire scores
-- The app calls generate_teacher_link only from the server (service role) and
-- does not call get_session_summary at all, so both become server-only.
-- is_clinic_staff() is left as is: the staff policies need it.
-- Safe to run more than once.

revoke execute on function public.generate_teacher_link(uuid, text, text, text) from public, anon, authenticated;
revoke execute on function public.get_session_summary(uuid) from public, anon, authenticated;
grant execute on function public.generate_teacher_link(uuid, text, text, text) to service_role;
grant execute on function public.get_session_summary(uuid) to service_role;

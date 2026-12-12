-- Scheduler hardening (docs/scheduler.md). Schedules nothing and sends nothing.
--
-- 1. Table privileges. The first migration granted select, update to service_role, but this database's default
--    privileges had already given service_role every privilege on the new table, so the grant narrowed nothing.
--    The application only marks a ticket used (update ... returning id). Tickets are created and deleted by
--    scheduler_call, which runs as the database owner.
revoke all on public.scheduler_tickets from service_role;
grant select, update on public.scheduler_tickets to service_role;

-- 2. Health of one scheduled job, read by the watchdog (lib/cron/scheduler-watchdog.ts). Ages are in seconds, so the
--    application compares numbers and never parses dates. Returns no ticket, no hash and no response body.
--    scheduled     an active pg_cron job with this name exists
--    ticket_age_s  since the database last fired the job (null: never)
--    used_age_s    since the last call the application accepted
--    ok_age_s      since the last call the application accepted and answered 2xx
--    last_status   HTTP status of the newest call that has an answer (pg_net keeps answers for about six hours)
create or replace function public.scheduler_health(p_job text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v jsonb;
begin
  if p_job is null or p_job !~ '^[a-z][a-z0-9-]{1,40}$' then raise exception 'scheduler_health: bad job'; end if;
  select jsonb_build_object(
    'scheduled', exists (select 1 from cron.job j where j.jobname = p_job and j.active),
    'ticket_age_s', (select floor(extract(epoch from now() - max(t.created_at)))::int
                       from public.scheduler_tickets t where t.job = p_job),
    'used_age_s', (select floor(extract(epoch from now() - max(t.created_at)))::int
                     from public.scheduler_tickets t where t.job = p_job and t.used_at is not null),
    'ok_age_s', (select floor(extract(epoch from now() - max(t.created_at)))::int
                   from public.scheduler_tickets t join net._http_response r on r.id = t.request_id
                  where t.job = p_job and t.used_at is not null
                    and r.status_code between 200 and 299 and r.timed_out is not true),
    'last_status', (select r.status_code
                      from public.scheduler_tickets t join net._http_response r on r.id = t.request_id
                     where t.job = p_job order by t.id desc limit 1)
  ) into v;
  return v;
end $$;
revoke all on function public.scheduler_health(text) from public, anon, authenticated;
grant execute on function public.scheduler_health(text) to service_role;

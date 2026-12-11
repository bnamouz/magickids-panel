-- Database-side scheduler for the application's cron endpoints.
-- Why: GitHub Actions `schedule` runs are delayed for hours and dropped on this repository, and the Vercel plan allows
-- only daily crons. pg_cron (inside this database) fires on time; pg_net sends the HTTP request.
--
-- No shared secret is used. Each call carries a one-time ticket: the database stores only its SHA-256, the endpoint
-- consumes it once (service role) and only within a few minutes. A ticket from any other database (staging, a restored
-- copy) does not exist here, so such a call is answered 403.
--
-- This migration schedules nothing. The schedule itself is a production-only step, see docs/scheduler.md.

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table if not exists public.scheduler_tickets (
  id bigint generated always as identity primary key,
  job text not null check (job ~ '^[a-z][a-z0-9-]{1,40}$'),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  request_id bigint,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
create index if not exists scheduler_tickets_created_idx on public.scheduler_tickets (created_at);
alter table public.scheduler_tickets enable row level security;
revoke all on public.scheduler_tickets from public, anon, authenticated;
grant select, update on public.scheduler_tickets to service_role;

-- Sends one authenticated POST to an application cron endpoint. Only this application's /api/cron/ paths are allowed,
-- so the function cannot be used to call anything else. Called by pg_cron (database owner); nobody else may execute it.
create or replace function public.scheduler_call(p_job text, p_path text, p_timeout_ms integer default 70000)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_ticket bigint;
  v_request bigint;
begin
  if p_job is null or p_job !~ '^[a-z][a-z0-9-]{1,40}$' then raise exception 'scheduler_call: bad job'; end if;
  if p_path is null or p_path !~ '^/api/cron/[a-z0-9-]{1,60}$' then raise exception 'scheduler_call: bad path'; end if;
  if p_timeout_ms is null or p_timeout_ms < 1000 or p_timeout_ms > 300000 then raise exception 'scheduler_call: bad timeout'; end if;

  delete from public.scheduler_tickets where created_at < now() - interval '2 days';

  insert into public.scheduler_tickets (job, token_hash)
  values (p_job, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'))
  returning id into v_ticket;

  select net.http_post(
    url := 'https://app.magickidsinstitute.com' || p_path,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-scheduler-ticket', v_token),
    timeout_milliseconds := p_timeout_ms
  ) into v_request;

  update public.scheduler_tickets set request_id = v_request where id = v_ticket;
  return v_request;
end $$;
revoke all on function public.scheduler_call(text, text, integer) from public, anon, authenticated, service_role;

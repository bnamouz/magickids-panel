# Database scheduler (pg_cron + pg_net)

## Why

The application's periodic jobs are HTTP endpoints under `/api/cron/`. Two schedulers were available and neither runs on time:

- **GitHub Actions `schedule`**: the `upay-reconcile` workflow asks for a run every 10 minutes (144 a day). In December 2026 it ran 1–3 times a day, hours apart. GitHub documents that scheduled runs are delayed under load and may be dropped.
- **Vercel Cron**: the project is on the Hobby plan, which allows one run per day per job.

The database (Supabase, PostgreSQL) can schedule on time with `pg_cron` and send the HTTP request with `pg_net`. Both extensions are included in the Supabase project at no extra cost.

## How it works

1. `pg_cron` runs `select public.scheduler_call('<job>', '/api/cron/<endpoint>')` on the schedule.
2. `scheduler_call` creates a random one-time ticket, stores only its SHA-256 in `public.scheduler_tickets`, and sends a POST to `https://app.magickidsinstitute.com/api/cron/<endpoint>` with the header `x-scheduler-ticket`. The host is fixed inside the function and only `/api/cron/` paths are accepted.
3. The endpoint calls `consumeSchedulerTicket(req, '<job>')` (`lib/cron/scheduler-ticket.ts`): the ticket must exist, belong to that job, be unused and younger than 5 minutes. It is marked used in the same statement, so it works once.

There is no shared secret to store, copy or rotate. A request from any other database (staging, a restored copy) carries a ticket that does not exist in production and is answered 403.

Existing ways in are unchanged: `x-reconcile-secret` (GitHub workflow, manual runs) and `Authorization: Bearer CRON_SECRET`. Overlapping runs are still skipped by the lease in `upay_cron_leases`.

## Rollout (each step needs the owner's explicit approval)

1. Merge and deploy the application change (the endpoint accepts tickets; nothing is scheduled yet).
2. Apply the migration `20261211200000_scheduler_tickets.sql` to production. It enables `pg_cron` and `pg_net`, creates the table and the function, and schedules nothing.
3. One manual call, then check the answer:

   ```sql
   select public.scheduler_call('upay-reconcile', '/api/cron/upay-reconcile');
   -- about a minute later
   select r.status_code, r.timed_out, r.error_msg, left(r.content, 300) as content
     from net._http_response r order by r.created desc limit 1;
   ```

   Expected: `status_code` 200.
4. Production only – start the schedule:

   ```sql
   select cron.schedule('upay-reconcile', '*/10 * * * *',
     $$select public.scheduler_call('upay-reconcile', '/api/cron/upay-reconcile')$$);
   ```

Do not run step 4 on staging.

## Checking that it runs

```sql
-- the schedule fired
select start_time, status, return_message from cron.job_run_details
 where jobid = (select jobid from cron.job where jobname = 'upay-reconcile') order by start_time desc limit 10;
-- the endpoint accepted the ticket (used_at is set)
select created_at, used_at from public.scheduler_tickets where job = 'upay-reconcile' order by id desc limit 10;
-- the HTTP answers (kept by pg_net for about 6 hours)
select t.created_at, r.status_code, r.timed_out, r.error_msg
  from public.scheduler_tickets t left join net._http_response r on r.id = t.request_id
 where t.job = 'upay-reconcile' order by t.id desc limit 10;
```

## Stopping

```sql
select cron.unschedule('upay-reconcile');
```

The GitHub workflow keeps working as before, so stopping the database schedule returns to the previous behaviour.

## Housekeeping

- Tickets older than two days are deleted by `scheduler_call` itself.
- `cron.job_run_details` grows by 144 rows a day for each 10-minute job. The daily job `scheduler-cleanup` (01:17 UTC) deletes rows older than 14 days:

  ```sql
  select cron.schedule('scheduler-cleanup', '17 1 * * *',
    $$delete from cron.job_run_details where end_time < now() - interval '14 days'$$);
  ```

## Production state

Since 12 December 2026 production runs `upay-reconcile` (every 10 minutes) and `scheduler-cleanup` (daily). `select jobname, schedule, active from cron.job` shows the current list.

## Watchdog (alert when the schedule stops)

Migration `20261212210000_scheduler_watchdog.sql`, `lib/cron/scheduler-watchdog.ts`, `/api/cron/scheduler-watchdog`.

`public.scheduler_health('<job>')` (service role only) summarises one job: is it scheduled, and how many seconds since the database last fired it, since the application last accepted a call, and since the last call that was accepted and answered 2xx. The watchdog endpoint reads it for `upay-reconcile`:

- A successful run in the last 30 minutes → `200 {healthy: true}`. If `SCHEDULER_HEARTBEAT_URL` (https) is set, the endpoint also sends a GET to it; unset means off.
- Otherwise → `503 {healthy: false, reason}` and one e-mail from the institute mailbox to the owner, at most one per six hours while it lasts (`clinic_notifications` id `scheduler-alert:upay-reconcile:<date>:<window>`). Reasons: `not_scheduled`, `no_runs` (the database did not fire), `not_accepted` (the application did not accept the calls), `failing` (accepted, but no 2xx answer).
- The state cannot be read (database unreachable, migration missing) → `503 {reason: "check_failed"}`, no e-mail.

The endpoint reads nothing from the request. Who calls it, and what each caller can notice:

| Caller | How often | Notices |
|---|---|---|
| The database (`scheduler-watchdog` job, one-time ticket) | every 10 minutes, five minutes after the re-check | the re-check answering errors or being rejected, within about 30–40 minutes |
| GitHub backup workflow (second step, `x-reconcile-secret`) | when GitHub runs it, in practice 1–3 times a day | also a database schedule that stopped firing; the run turns red, so GitHub notifies as well |
| Vercel cron (`vercel.json`, `Bearer CRON_SECRET`) | once a day, 04:00 UTC | the same, at least once a day |

Limit to know: if pg_cron or pg_net stops entirely, the database cannot call the watchdog either, so only the two slower callers notice, hours later. An external heartbeat monitor closes that gap: it expects the GET from `SCHEDULER_HEARTBEAT_URL` every 10 minutes and alerts by itself when the pings stop, whatever the cause (database, application, hosting). It needs an account at such a service and the URL as a production environment variable; both are the owner's decision.

Rollout (each step needs the owner's explicit approval; the migration goes first, because the endpoint answers 503 without it):

1. Apply `20261212210000_scheduler_watchdog.sql` to production. It narrows `service_role` on `scheduler_tickets` to select and update and creates `scheduler_health`. It schedules and sends nothing.
2. Merge and deploy.
3. One manual check, expected `200` with `"healthy":true`, no e-mail:

   ```sql
   select public.scheduler_call('scheduler-watchdog', '/api/cron/scheduler-watchdog');
   ```

4. Optional, once: the fixed test e-mail to the owner (`scheduler-alert-test:v1`; a second call sends nothing):

   ```sql
   select public.scheduler_call('scheduler-watchdog-test', '/api/cron/scheduler-watchdog');
   ```

5. Production only – start the watchdog schedule:

   ```sql
   select cron.schedule('scheduler-watchdog', '5,15,25,35,45,55 * * * *',
     $$select public.scheduler_call('scheduler-watchdog', '/api/cron/scheduler-watchdog')$$);
   ```

When `upay-reconcile` is stopped on purpose, stop the watchdog too (`select cron.unschedule('scheduler-watchdog');`), otherwise it reports `not_scheduled` every six hours.

## Adding another endpoint later

Add `|| (await consumeSchedulerTicket(req, '<job>'))` to that endpoint's authorization and schedule it with `cron.schedule` as in step 4. Candidates to review: `/api/cron/treatments` (no scheduler configured, see THERAPISTS.md) and `/api/cron/intake-link-retry` (GitHub workflow set for 17:00 and 18:00 UTC; in December 2026 its runs started 8–15 hours late). Each one changes when messages are sent to families, so each needs its own approval.

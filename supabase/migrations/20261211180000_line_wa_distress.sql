-- Distress / self-harm messages on the clinic and personal lines: a high-priority owner task.
-- Additive: new reason 'distress' and a priority column (existing rows stay 'normal').
alter table public.wa_calendar_tasks drop constraint if exists wa_calendar_tasks_reason_check;
alter table public.wa_calendar_tasks add constraint wa_calendar_tasks_reason_check
  check (reason in ('doctor_request','owner_requested','callback','distress'));
alter table public.wa_calendar_tasks add column if not exists priority text not null default 'normal'
  check (priority in ('normal','high'));
create index if not exists wa_calendar_tasks_high_open_idx on public.wa_calendar_tasks (created_at) where synced_at is null and priority = 'high';

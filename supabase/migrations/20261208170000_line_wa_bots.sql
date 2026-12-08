-- WhatsApp auto-reply bots for the pediatrics clinic line (054-349-6656) and the owner's personal
-- line (050-995-5137). Same engine and safety model as the institute bot (institute_wa_*):
-- every event is claimed once by provider id, replies go only to the chat that wrote, nothing is
-- ever forwarded, and caps are enforced atomically here before any send.
--
-- Separate tables keyed by (line, chat_phone) instead of a column on institute_wa_*: those tables
-- are keyed by chat_phone alone (PK + FK + PostgREST upsert onConflict), and the same parent often
-- writes to both the institute and the clinic. Changing that key would change the institute bot's
-- queries; this keeps the institute bot byte-for-byte unchanged. The inbox reads both and filters by line.
create table if not exists public.line_wa_chats (
  line text not null check (line in ('clinic','personal')),
  chat_phone text not null check (chat_phone ~ '^[0-9]{6,20}$'),
  chat_id text check (chat_id is null or length(chat_id) <= 80),
  name text check (name is null or length(name) <= 160),
  language text check (language is null or language in ('he','ar')),
  paused_until timestamptz,
  paused_reason text check (paused_reason is null or paused_reason in ('staff_takeover','manual')),
  -- Set when the bot must never answer this chat again (personal line: the patient insisted on the doctor).
  bot_stopped_at timestamptz,
  needs_staff boolean not null default false,
  staff_reason text check (staff_reason is null or length(staff_reason) <= 200),
  staff_flagged_at timestamptz,
  handled_at timestamptz,
  handled_by uuid,
  last_inbound_at timestamptz,
  last_outbound_at timestamptz,
  last_preview text check (last_preview is null or length(last_preview) <= 200),
  auto_reply_window_start timestamptz,
  auto_reply_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (line, chat_phone)
);
create index if not exists line_wa_chats_queue_idx on public.line_wa_chats (line, needs_staff desc, last_inbound_at desc nulls last);

create table if not exists public.line_wa_messages (
  id uuid primary key default gen_random_uuid(),
  line text not null check (line in ('clinic','personal')),
  chat_phone text not null,
  direction text not null check (direction in ('inbound','bot','bot_echo','staff')),
  -- Provider ids are unique per UltraMsg instance, i.e. per line.
  provider_id text check (provider_id is null or length(provider_id) <= 200),
  reference_id text unique check (reference_id is null or length(reference_id) <= 80),
  send_id text check (send_id is null or length(send_id) <= 80),
  body text check (body is null or length(body) <= 8000),
  type text not null default 'chat' check (length(type) <= 40),
  mode text not null check (mode in ('off','shadow','on')),
  status text not null default 'received' check (status in ('received','skipped','shadow','sending','sent','failed','uncertain','matched')),
  created_at timestamptz not null default now(),
  meta jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object'),
  unique (line, provider_id),
  foreign key (line, chat_phone) references public.line_wa_chats(line, chat_phone) on delete cascade
);
create index if not exists line_wa_messages_chat_idx on public.line_wa_messages (line, chat_phone, created_at desc);
create index if not exists line_wa_messages_bot_idx on public.line_wa_messages (line, created_at desc) where direction = 'bot';

-- Tasks for the owner (doctor requests, "the patient wants the doctor", call-backs).
-- In mode 'on', doctor_request / owner_requested rows are also created right away as a Google Task for the
-- owner (same logic as POST /api/nour/create-task) and get synced_at + google_task_id. Rows left with
-- synced_at null and mode 'on' are for an external process to add to the owner's Google Calendar.
-- Rows with mode 'shadow' only record what would have been created and must not be synced.
-- No medical detail: summary holds only the request type.
create table if not exists public.wa_calendar_tasks (
  id uuid primary key default gen_random_uuid(),
  line text not null check (line in ('institute','clinic','personal')),
  chat_phone text not null check (chat_phone ~ '^[0-9]{6,20}$'),
  first_name text check (first_name is null or length(first_name) <= 60),
  phone_last4 text not null check (phone_last4 ~ '^[0-9]{4}$'),
  reason text not null check (reason in ('doctor_request','owner_requested','callback')),
  mode text not null default 'on' check (mode in ('shadow','on')),
  summary text not null check (length(summary) between 1 and 120),
  created_at timestamptz not null default now(),
  synced_at timestamptz,
  google_task_id text check (google_task_id is null or length(google_task_id) <= 200)
);
-- One open task per chat and reason: repeated messages do not create duplicates.
create unique index if not exists wa_calendar_tasks_open_idx on public.wa_calendar_tasks (line, chat_phone, reason) where synced_at is null;
create index if not exists wa_calendar_tasks_unsynced_idx on public.wa_calendar_tasks (created_at) where synced_at is null and mode = 'on';

alter table public.line_wa_chats enable row level security;
alter table public.line_wa_messages enable row level security;
alter table public.wa_calendar_tasks enable row level security;
-- No policies on purpose: only the server (service role) reads and writes these tables.
revoke all on public.line_wa_chats, public.line_wa_messages, public.wa_calendar_tasks from public, anon, authenticated;
grant all on public.line_wa_chats, public.line_wa_messages, public.wa_calendar_tasks to service_role;

-- Same contract as institute_wa_reserve_reply (incl. the 30-minute burst guard), scoped to one line,
-- and it also refuses chats where the bot was stopped. Serialised per line by an advisory lock.
create or replace function public.line_wa_reserve_reply(
  p_line text, p_chat text, p_body text, p_mode text, p_type text,
  p_chat_cap integer, p_global_cap integer, p_window_minutes integer, p_meta jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare c public.line_wa_chats; n_chat integer; n_global integer; ref text; new_id uuid;
begin
 if p_mode not in ('shadow','on') then return jsonb_build_object('result','mode_off'); end if;
 if p_line not in ('clinic','personal') then return jsonb_build_object('result','invalid_line'); end if;
 perform pg_advisory_xact_lock(hashtext('line_wa_reserve_reply:' || p_line));
 select * into c from public.line_wa_chats where line = p_line and chat_phone = p_chat for update;
 if not found then return jsonb_build_object('result','no_chat'); end if;
 if c.bot_stopped_at is not null then return jsonb_build_object('result','stopped'); end if;
 if c.paused_until is not null and c.paused_until > now() then return jsonb_build_object('result','paused'); end if;
 if exists (select 1 from public.line_wa_messages
   where line = p_line and chat_phone = p_chat and direction = 'bot' and body = p_body
     and status in ('shadow','sending','sent','uncertain')
     and created_at > now() - interval '30 minutes') then
  return jsonb_build_object('result','duplicate_reply');
 end if;
 select count(*) into n_chat from public.line_wa_messages
  where line = p_line and chat_phone = p_chat and direction = 'bot' and status in ('shadow','sending','sent','uncertain')
    and created_at > now() - make_interval(mins => p_window_minutes);
 if n_chat >= p_chat_cap then
  update public.line_wa_chats set needs_staff = true, staff_reason = 'auto_reply_cap',
   staff_flagged_at = coalesce(staff_flagged_at, now()), handled_at = null, updated_at = now() where line = p_line and chat_phone = p_chat;
  return jsonb_build_object('result','chat_cap');
 end if;
 select count(*) into n_global from public.line_wa_messages
  where line = p_line and direction = 'bot' and status in ('shadow','sending','sent','uncertain')
    and created_at > now() - interval '1 hour';
 if n_global >= p_global_cap then
  update public.line_wa_chats set needs_staff = true, staff_reason = 'global_cap',
   staff_flagged_at = coalesce(staff_flagged_at, now()), handled_at = null, updated_at = now() where line = p_line and chat_phone = p_chat;
  return jsonb_build_object('result','global_cap');
 end if;
 ref := 'mkbot-' || replace(gen_random_uuid()::text, '-', '');
 insert into public.line_wa_messages (line, chat_phone, direction, reference_id, body, type, mode, status, meta)
  values (p_line, p_chat, 'bot', ref, p_body, coalesce(p_type, 'chat'), p_mode, case when p_mode = 'on' then 'sending' else 'shadow' end, coalesce(p_meta, '{}'::jsonb))
  returning id into new_id;
 update public.line_wa_chats set
  auto_reply_window_start = case when auto_reply_window_start is null or auto_reply_window_start < now() - make_interval(mins => p_window_minutes) then now() else auto_reply_window_start end,
  auto_reply_count = n_chat + 1,
  last_outbound_at = case when p_mode = 'on' then now() else last_outbound_at end,
  updated_at = now()
  where line = p_line and chat_phone = p_chat;
 return jsonb_build_object('result','ok','id',new_id,'reference_id',ref);
end $$;
revoke all on function public.line_wa_reserve_reply(text,text,text,text,text,integer,integer,integer,jsonb) from public, anon, authenticated;
grant execute on function public.line_wa_reserve_reply(text,text,text,text,text,integer,integer,integer,jsonb) to service_role;

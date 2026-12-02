-- Treatment diary: rooms, follow-up sessions, session completion and the parent
-- payment step (cash or card, full or 20% deposit) before an appointment enters
-- the institute calendar. Additive: new tables, three nullable columns on
-- treatment_requests, two triggers and service-only functions. Existing rows keep
-- room NULL and behave as before. Application code is gated by
-- TREATMENT_SERIES_ENABLED / TREATMENT_PAYMENT_STEP_ENABLED.

create table public.institute_rooms (
 key text primary key check(key ~ '^[a-z][a-z0-9_]{1,30}$'),
 label_he text not null check(length(label_he) between 2 and 60),
 sort integer not null default 0,
 active boolean not null default true
);
alter table public.institute_rooms enable row level security;
revoke all on public.institute_rooms from public,anon,authenticated;
grant select,insert,update on public.institute_rooms to service_role;
insert into public.institute_rooms(key,label_he,sort) values
 ('doctor','חדר רופא',10),('treatment','חדר טיפולים',20),('psychologist','חדר פסיכולוג',30),
 ('workshop','שטח הסדנאות',40),('classroom','כיתת לימוד ומוזיקה',50),('art','חדר תרפיה באומנות',60);

alter table public.treatment_requests
 add column room text references public.institute_rooms(key),
 add column completed_at timestamptz,
 add column followup_of uuid references public.treatment_requests(id);
create index treatment_requests_room on public.treatment_requests(room,scheduled_at) where status='scheduled' and room is not null;

-- One room holds one scheduled treatment at a time. Same lock as the calendar
-- reservation guard (re-entrant inside one transaction), so both checks serialize.
create function public.guard_treatment_room() returns trigger
language plpgsql set search_path='' as $$
begin
 if new.status<>'scheduled' or new.room is null or new.scheduled_at is null or new.duration_minutes is null then return new; end if;
 perform pg_advisory_xact_lock(2026101401);
 if exists(select 1 from public.treatment_requests x where x.id<>new.id and x.status='scheduled' and x.room=new.room
   and x.scheduled_at<new.scheduled_at+make_interval(mins=>new.duration_minutes)
   and x.scheduled_at+make_interval(mins=>x.duration_minutes)>new.scheduled_at)
 then raise exception 'room_taken' using errcode='23P01'; end if;
 return new;
end $$;
revoke all on function public.guard_treatment_room() from public,anon,authenticated;
grant execute on function public.guard_treatment_room() to service_role;
create trigger zy_treatment_room_guard before insert or update of scheduled_at,duration_minutes,status,room
 on public.treatment_requests for each row execute function public.guard_treatment_room();

-- Payment plan of one appointment. 'awaiting' = the time is held in the database
-- (status 'scheduled') but not yet written to the calendar.
create table public.treatment_payment_plans (
 request_id uuid primary key references public.treatment_requests(id) on delete cascade,
 therapist_id uuid not null references public.therapists(id),
 price_agorot integer not null check(price_agorot between 100 and 500000),
 deposit_agorot integer not null check(deposit_agorot between 100 and 500000),
 status text not null default 'awaiting' check(status in ('awaiting','confirmed','released','void')),
 method text check(method in ('cash','card')),
 share text check(share in ('full','deposit')),
 token_version uuid not null default gen_random_uuid(),
 hold_expires_at timestamptz not null,
 chosen_at timestamptz, confirmed_at timestamptz, confirmed_by uuid, released_at timestamptz,
 completed_at timestamptz, balance_requested_at timestamptz, cash_received_at timestamptz,
 checkout_started_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 check(deposit_agorot<=price_agorot),
 check(status<>'confirmed' or method is not null),
 check((method='card')=(share is not null))
);
create index treatment_payment_plans_open on public.treatment_payment_plans(hold_expires_at) where status='awaiting';
alter table public.treatment_payment_plans enable row level security;
revoke all on public.treatment_payment_plans from public,anon,authenticated;
grant select,insert,update on public.treatment_payment_plans to service_role;

-- Card attempts of a plan. Each row is one hosted checkout (payment_links row).
-- plan_version = the plan's token_version when the checkout was opened: money paid for an
-- earlier appointment cycle of the same request never counts for a later one.
create table public.treatment_plan_links (
 link_id uuid primary key references public.payment_links(id),
 request_id uuid not null references public.treatment_payment_plans(request_id) on delete cascade,
 plan_version uuid not null,
 kind text not null check(kind in ('full','deposit','balance')),
 created_at timestamptz not null default now()
);
create index treatment_plan_links_request on public.treatment_plan_links(request_id,created_at desc);
alter table public.treatment_plan_links enable row level security;
revoke all on public.treatment_plan_links from public,anon,authenticated;
grant select,insert on public.treatment_plan_links to service_role;

-- History rows written by the system when a hold is released.
alter table public.treatment_request_changes drop constraint treatment_request_changes_actor_check;
alter table public.treatment_request_changes add constraint treatment_request_changes_actor_check
 check(actor in ('therapist','staff','parent','system'));

-- Lock order of every function below: treatment_requests row first, then the plan row
-- (the same order as the cancellation functions, whose trigger voids the plan).

-- Closes every hosted checkout of the request that has no result yet. A capture that
-- still arrives on a closed checkout goes to staff review (stage3_settle: 'late').
create function public.close_treatment_plan_links(p_id uuid)
returns void language sql security invoker set search_path='' as $$
 update public.payment_links l set revoked_at=now() from public.treatment_plan_links pl
  where pl.link_id=l.id and pl.request_id=p_id and l.paid_at is null and l.review_reason is null and l.revoked_at is null;
$$;
-- Verified card money of the current cycle of a plan, in agorot. The checkouts are locked first,
-- so a capture that is being settled right now is waited for and then counted.
create function public.treatment_plan_paid(p_id uuid,p_version uuid)
returns integer language plpgsql security invoker set search_path='' as $$
begin
 perform 1 from public.payment_links l join public.treatment_plan_links pl on pl.link_id=l.id where pl.request_id=p_id for update of l;
 return (select coalesce(sum(l.amount_agorot),0)::integer from public.treatment_plan_links pl join public.payment_links l on l.id=pl.link_id
  where pl.request_id=p_id and pl.plan_version=p_version and l.paid_at is not null and l.review_reason is null);
end $$;

-- Open (or reopen for a new time) the plan of a freshly scheduled request.
create function public.open_treatment_plan(p_id uuid,p_therapist uuid,p_price integer,p_hold timestamptz)
returns text language plpgsql security invoker set search_path='' as $$
declare r public.treatment_requests; d integer;
begin
 select * into r from public.treatment_requests where id=p_id for update;
 if not found or r.therapist_id is distinct from p_therapist then return 'not_assigned'; end if;
 if r.status<>'scheduled' or r.scheduled_at is null then return 'invalid_state'; end if;
 if p_price is null or p_price<100 or p_price>500000 or p_hold is null or p_hold<=now() or p_hold>=r.scheduled_at then return 'invalid_request'; end if;
 d:=greatest(100,least(p_price,(round(p_price*0.2/100.0)*100)::integer));
 insert into public.treatment_payment_plans(request_id,therapist_id,price_agorot,deposit_agorot,hold_expires_at)
  values(p_id,p_therapist,p_price,d,p_hold)
 on conflict(request_id) do update set therapist_id=excluded.therapist_id,price_agorot=excluded.price_agorot,deposit_agorot=excluded.deposit_agorot,
  hold_expires_at=excluded.hold_expires_at,status='awaiting',method=null,share=null,token_version=gen_random_uuid(),
  chosen_at=null,confirmed_at=null,confirmed_by=null,released_at=null,completed_at=null,balance_requested_at=null,cash_received_at=null,
  checkout_started_at=null,updated_at=now()
  where public.treatment_payment_plans.status<>'awaiting';
 if not found then return 'kept'; end if;
 perform public.close_treatment_plan_links(p_id);
 return 'opened';
end $$;

-- Parent chose (cash), a card payment settled, or staff confirmed by hand.
-- 'paid' = a cash confirmation was asked while verified card money already exists: the caller confirms by card instead.
create function public.confirm_treatment_plan(p_id uuid,p_method text,p_share text,p_staff uuid)
returns text language plpgsql security invoker set search_path='' as $$
declare p public.treatment_payment_plans; r public.treatment_requests;
begin
 if p_method not in ('cash','card') or (p_method='card')<>(p_share in ('full','deposit')) or (p_method='cash' and p_share is not null) then return 'invalid_request'; end if;
 select * into r from public.treatment_requests where id=p_id for update;
 select * into p from public.treatment_payment_plans where request_id=p_id for update;
 if not found then return 'not_found'; end if;
 if p.status='confirmed' then return 'already'; end if;
 if p.status<>'awaiting' then return 'closed'; end if;
 if r.status<>'scheduled' then
  update public.treatment_payment_plans set status='void',updated_at=now() where request_id=p_id;
  perform public.close_treatment_plan_links(p_id);
  return 'closed';
 end if;
 if p_method='cash' and public.treatment_plan_paid(p_id,p.token_version)>0 then return 'paid'; end if;
 if p_method='card' and public.treatment_plan_paid(p_id,p.token_version)<p.deposit_agorot then return 'unpaid'; end if;
 update public.treatment_payment_plans set status='confirmed',method=p_method,share=p_share,chosen_at=coalesce(chosen_at,now()),
  confirmed_at=now(),confirmed_by=p_staff,updated_at=now() where request_id=p_id;
 perform public.close_treatment_plan_links(p_id);
 update public.treatment_requests set calendar_sync='pending',updated_at=now() where id=p_id and calendar_sync<>'synced';
 return 'confirmed';
end $$;

-- Release a held time: the parent declined, or did not choose in time. The patient
-- stays on the therapist's list and waits for a new time.
create function public.release_treatment_hold(p_id uuid,p_change uuid,p_reason text)
returns text language plpgsql security invoker set search_path='' as $$
declare p public.treatment_payment_plans; r public.treatment_requests;
begin
 if p_reason not in ('payment_hold_expired','payment_declined') then return 'invalid_request'; end if;
 perform pg_advisory_xact_lock(2026091202);
 select * into r from public.treatment_requests where id=p_id for update;
 select * into p from public.treatment_payment_plans where request_id=p_id for update;
 if not found or p.status<>'awaiting' then return 'not_awaiting'; end if;
 -- Verified card money is already there (the confirmation is about to follow): never release.
 if public.treatment_plan_paid(p_id,p.token_version)>0 then return 'paid'; end if;
 if r.calendar_sync='syncing' and r.calendar_sync_started_at>now()-interval '10 minutes' then return 'busy'; end if;
 if p_reason='payment_hold_expired' then
  if r.status='scheduled' and least(p.hold_expires_at,r.scheduled_at-interval '1 hour')>now() then return 'not_due'; end if;
  -- A hosted checkout opened in the last 30 minutes may still be captured.
  if exists(select 1 from public.treatment_plan_links pl join public.payment_links l on l.id=pl.link_id
    where pl.request_id=p_id and pl.plan_version=p.token_version and l.upay_payment_id is not null and l.paid_at is null and l.review_reason is null
     and l.revoked_at is null and l.created_at>now()-interval '30 minutes') then return 'paying'; end if;
 end if;
 update public.treatment_payment_plans set status='released',released_at=now(),updated_at=now() where request_id=p_id;
 perform public.close_treatment_plan_links(p_id);
 if r.status='scheduled' then
  update public.treatment_requests set status='contacted',scheduled_at=null,
   calendar_sync=case when r.calendar_event_id is not null then 'pending' else 'none' end,updated_at=now() where id=p_id;
  insert into public.treatment_request_changes(id,request_id,therapist_id,kind,reason,previous_at,new_at,note,whatsapp,actor,staff_id)
   values(p_change,p_id,r.therapist_id,'cancelled',p_reason,r.scheduled_at,null,null,'skipped',
    case when p_reason='payment_declined' then 'parent' else 'system' end,null);
 end if;
 return 'released';
end $$;

-- The therapist marks the session as finished. The calendar event stays.
create function public.complete_treatment_session(p_id uuid,p_therapist uuid,p_cash boolean)
returns text language plpgsql security invoker set search_path='' as $$
declare r public.treatment_requests; p public.treatment_payment_plans; cash boolean;
begin
 perform pg_advisory_xact_lock(2026091202);
 select * into r from public.treatment_requests where id=p_id for update;
 if not found or r.therapist_id is distinct from p_therapist then return 'not_assigned'; end if;
 if r.status='closed' and r.completed_at is not null then return 'already'; end if;
 if r.status<>'scheduled' then return 'invalid_state'; end if;
 if r.calendar_sync='syncing' then return 'busy'; end if;
 if r.scheduled_at>now() then return 'too_early'; end if;
 if exists(select 1 from public.treatment_payment_plans where request_id=p_id and status='awaiting') then return 'awaiting_payment'; end if;
 update public.treatment_requests set status='closed',completed_at=now(),updated_at=now() where id=p_id;
 select * into p from public.treatment_payment_plans where request_id=p_id and status='confirmed' for update;
 if found then
  cash:=coalesce(p_cash,false) and public.treatment_plan_paid(p_id,p.token_version)<p.price_agorot;
  update public.treatment_payment_plans set completed_at=now(),updated_at=now(),
   cash_received_at=case when cash then now() else cash_received_at end where request_id=p_id;
  -- Cash was received: an open card checkout must not be charged on top of it.
  if cash then perform public.close_treatment_plan_links(p_id); end if;
 end if;
 return 'completed';
end $$;

-- Staff: the open amount of a finished session was received in cash.
create function public.mark_treatment_cash_received(p_id uuid)
returns text language plpgsql security invoker set search_path='' as $$
declare p public.treatment_payment_plans; r public.treatment_requests;
begin
 select * into r from public.treatment_requests where id=p_id for update;
 select * into p from public.treatment_payment_plans where request_id=p_id for update;
 if not found or p.status<>'confirmed' or p.completed_at is null or p.cash_received_at is not null
  or public.treatment_plan_paid(p_id,p.token_version)>=p.price_agorot then return 'invalid_state'; end if;
 update public.treatment_payment_plans set cash_received_at=now(),updated_at=now() where request_id=p_id;
 perform public.close_treatment_plan_links(p_id);
 return 'saved';
end $$;

-- Ties a freshly created hosted checkout to the plan, only while the plan still expects that
-- payment. Otherwise the checkout is closed before the parent ever receives it.
create function public.bind_treatment_plan_link(p_id uuid,p_link uuid,p_kind text,p_version uuid)
returns text language plpgsql security invoker set search_path='' as $$
declare p public.treatment_payment_plans; r public.treatment_requests; ok boolean;
begin
 select * into r from public.treatment_requests where id=p_id for update;
 select * into p from public.treatment_payment_plans where request_id=p_id for update;
 ok:=found and r.id is not null and p.token_version=p_version and (
  (p_kind in ('full','deposit') and p.status='awaiting' and r.status='scheduled'
   and least(p.hold_expires_at,r.scheduled_at-interval '1 hour')>now()
   -- A first payment that was verified a moment ago is about to confirm the plan: no second checkout.
   and public.treatment_plan_paid(p_id,p.token_version)=0)
  or (p_kind='balance' and p.status='confirmed' and p.method='card' and r.completed_at is not null and p.cash_received_at is null
   and public.treatment_plan_paid(p_id,p.token_version)<p.price_agorot));
 if not coalesce(ok,false) then
  update public.payment_links set revoked_at=now() where id=p_link and paid_at is null and revoked_at is null;
  return 'closed';
 end if;
 -- Earlier attempts without a result are closed: only one checkout can count.
 perform public.close_treatment_plan_links(p_id);
 insert into public.treatment_plan_links(link_id,request_id,plan_version,kind) values(p_link,p_id,p.token_version,p_kind);
 if p.status='awaiting' then
  update public.treatment_payment_plans set method='card',share=p_kind,chosen_at=now(),updated_at=now() where request_id=p_id;
 end if;
 return 'bound';
end $$;

-- An appointment that stops being scheduled without being completed (cancelled by
-- the therapist, the parent or staff, or the patient was removed) voids its plan.
create function public.void_treatment_plan() returns trigger
language plpgsql set search_path='' as $$
begin
 if old.status='scheduled' and new.status<>'scheduled' and new.completed_at is null then
  update public.treatment_payment_plans set status='void',updated_at=now() where request_id=new.id and status in ('awaiting','confirmed');
  perform public.close_treatment_plan_links(new.id);
 end if;
 return null;
end $$;
create trigger treatment_plan_void after update of status on public.treatment_requests
 for each row execute function public.void_treatment_plan();

revoke all on function public.open_treatment_plan(uuid,uuid,integer,timestamptz),public.confirm_treatment_plan(uuid,text,text,uuid),
 public.release_treatment_hold(uuid,uuid,text),public.complete_treatment_session(uuid,uuid,boolean),public.void_treatment_plan(),
 public.close_treatment_plan_links(uuid),public.treatment_plan_paid(uuid,uuid),public.mark_treatment_cash_received(uuid),
 public.bind_treatment_plan_link(uuid,uuid,text,uuid)
 from public,anon,authenticated;
grant execute on function public.open_treatment_plan(uuid,uuid,integer,timestamptz),public.confirm_treatment_plan(uuid,text,text,uuid),
 public.release_treatment_hold(uuid,uuid,text),public.complete_treatment_session(uuid,uuid,boolean),public.void_treatment_plan(),
 public.close_treatment_plan_links(uuid),public.treatment_plan_paid(uuid,uuid),public.mark_treatment_cash_received(uuid),
 public.bind_treatment_plan_link(uuid,uuid,text,uuid)
 to service_role;

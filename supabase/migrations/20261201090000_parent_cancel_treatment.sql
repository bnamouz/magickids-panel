-- Parent self-cancellation of a scheduled treatment appointment (personal link in
-- the therapist-time message). Applied to production on 2026-12-01 with the owner's
-- approval (schema_migrations version 20261130231618, name parent_cancel_treatment).
-- Additive: widens the actor check of treatment_request_changes to accept 'parent'
-- and adds one service-only function. Existing functions and rows are unchanged.
-- Before this file is applied the app calls a function that does not exist, the
-- call fails and the parent sees "unavailable" with nothing changed.

do $$
declare c text;
begin
 for c in select con.conname from pg_constraint con
   where con.conrelid='public.treatment_request_changes'::regclass and con.contype='c'
     and pg_get_constraintdef(con.oid) ilike '%actor%' and pg_get_constraintdef(con.oid) not ilike '%staff_id%'
 loop execute format('alter table public.treatment_request_changes drop constraint %I',c); end loop;
end $$;
alter table public.treatment_request_changes add constraint treatment_request_changes_actor_check
 check(actor in ('therapist','staff','parent'));

-- Same transaction as cancel_treatment_appointment, plus: the start the parent saw
-- in the preview must still be the booked start, and it must still be in the
-- future (database clock, after the lock). Otherwise nothing changes.
create function public.parent_cancel_treatment_appointment(p_id uuid,p_expected timestamptz,p_change uuid)
returns text language plpgsql security invoker set search_path='' as $$
declare r public.treatment_requests;
begin
 perform pg_advisory_xact_lock(2026091202);
 select * into r from public.treatment_requests where id=p_id for update;
 if not found then return 'not_found'; end if;
 if r.therapist_id is null then return 'not_assigned'; end if;
 if r.calendar_sync='syncing' then return 'busy'; end if;
 if r.status<>'scheduled' then return 'invalid_state'; end if;
 if r.scheduled_at is distinct from p_expected then return 'changed'; end if;
 if r.scheduled_at<=clock_timestamp() then return 'past'; end if;
 update public.treatment_requests set status='contacted',scheduled_at=null,
  calendar_sync=case when r.calendar_event_id is not null then 'pending' else 'none' end,
  updated_by=null,updated_at=now() where id=p_id;
 insert into public.treatment_request_changes(id,request_id,therapist_id,kind,reason,previous_at,new_at,note,whatsapp,actor,staff_id)
  values(p_change,p_id,r.therapist_id,'cancelled','parent_cancelled',r.scheduled_at,null,null,'skipped','parent',null);
 return 'cancelled';
end $$;
revoke all on function public.parent_cancel_treatment_appointment(uuid,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.parent_cancel_treatment_appointment(uuid,timestamptz,uuid) to service_role;

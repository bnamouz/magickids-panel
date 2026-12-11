-- Nour: one-off reclassification of nour_calls.outcome for the last 60 days,
-- using the same rules as lib/nour/call-outcome.ts. NOT a migration; run by hand.
--
--   1. Call cut by a guardrail             -> 'escalated'
--      (unless it already ended as meeting_booked / task_created / callback_requested)
--   2. Caller said nothing meaningful       -> 'dropped'
--      (no user turn with content; "...", "hello?", "ألو", "הלו" do not count)
--   3. Caller spoke but analysis said 'dropped' -> tool used (book_* -> meeting_booked,
--      escalate -> escalated, create_task -> task_created), otherwise 'info_only'.
--      Older rows did not store tool results, so a called tool counts as done.
--   4. Anything else keeps its outcome.
--
-- The previous value is kept in raw_summary->'outcome_before_reclass'.
-- Step A builds a session-only temp table and previews the changes (no writes
-- to nour_calls). Run step B in the same session only after checking it.

-- A. Preview ---------------------------------------------------------------
drop table if exists pg_temp.nour_reclass;
create temp table nour_reclass as
with base as (
  select c.id, c.outcome, c.agent_tool_calls,
         coalesce(c.raw_summary->'transcript', '[]'::jsonb) as transcript
  from public.nour_calls c
  where coalesce(c.call_started_at, c.created_at) >= now() - interval '60 days'
    and jsonb_typeof(coalesce(c.raw_summary->'transcript', '[]'::jsonb)) = 'array'
),
flags as (
  select b.*,
    exists (
      select 1
      from jsonb_array_elements(b.transcript) t,
           regexp_split_to_table(
             lower(regexp_replace(coalesce(t->>'message', ''), '[ً-ْـ]', '', 'g')),
             '[[:space:][:punct:]،؟؛…«»—–]+') w
      where t->>'role' = 'user'
        and w <> ''
        and w not in ('hello','hi','alo','allo','halo','yes','ok',
                      'הלו','אלו','כן','אה','אהה','אמ','אממ','מה',
                      'الو','ألو','آلو','هلو','اه','آه','أه','آآ','آآآ','اا','نعم','أيوا','ايوا')
    ) as spoke,
    (
      exists (select 1 from jsonb_array_elements(b.transcript) t
              where jsonb_typeof(t->'triggered_guardrails') = 'array' and jsonb_array_length(t->'triggered_guardrails') > 0)
      or exists (select 1 from jsonb_array_elements(coalesce(b.agent_tool_calls, '[]'::jsonb)) a
                 where a->>'tool_name' = 'guardrail_triggered')
    ) as guardrail,
    (select array_agg(distinct a->>'tool_name')
       from jsonb_array_elements(coalesce(b.agent_tool_calls, '[]'::jsonb)) a) as tools
  from base b
),
proposed as (
  select f.id, f.outcome as old_outcome,
    case
      when f.guardrail then
        case when f.outcome in ('meeting_booked','task_created','callback_requested') then f.outcome else 'escalated' end
      when not f.spoke then 'dropped'
      when f.outcome = 'dropped' or f.outcome is null then
        case
          when f.tools && array['book_clinic_appointment','book_meeting'] then 'meeting_booked'
          when f.tools && array['escalate'] then 'escalated'
          when f.tools && array['create_task'] then 'task_created'
          else 'info_only'
        end
      else f.outcome
    end as new_outcome
  from flags f
)
select * from proposed;

select old_outcome, new_outcome, count(*)
from nour_reclass
group by 1, 2
order by 1, 2;

-- B. Apply (same session; check the counts, then COMMIT or ROLLBACK) --------
-- begin;
-- update public.nour_calls c
--    set outcome = r.new_outcome,
--        raw_summary = coalesce(c.raw_summary, '{}'::jsonb)
--                      || jsonb_build_object('outcome_before_reclass', r.old_outcome)
--   from nour_reclass r
--  where r.id = c.id
--    and r.new_outcome is distinct from r.old_outcome;
-- commit;

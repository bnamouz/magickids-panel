-- Nour: suggest numbers for public.nour_block_list (read-only, run on demand).
--
-- A candidate called at least 4 times in the last 7 days and never said anything
-- meaningful: every call was under 10 seconds and was logged as 'dropped'.
-- Numbers that are VIP, known contacts or already blocked are excluded.
-- Review before blocking: a parent with bad reception can look the same.
--
-- To block one after review:
--   insert into public.nour_block_list (phone_e164, reason, added_by)
--   values ('+9725XXXXXXXX', 'repeated silent calls', 'staff name')
--   on conflict (phone_e164) do nothing;

with recent as (
  select caller_phone, duration_seconds, outcome, coalesce(call_started_at, created_at) as at
  from public.nour_calls
  where coalesce(call_started_at, created_at) >= now() - interval '7 days'
    and caller_phone like '+%'
)
select
  r.caller_phone,
  '…' || right(r.caller_phone, 4)                      as last4,
  count(*)                                              as calls_7d,
  max(r.duration_seconds)                               as longest_secs,
  round(avg(r.duration_seconds)::numeric, 1)            as avg_secs,
  min(r.at)                                             as first_call,
  max(r.at)                                             as last_call
from recent r
where not exists (select 1 from public.nour_vip_list v where v.phone_e164 = r.caller_phone)
  and not exists (select 1 from public.nour_contacts_cache c where c.phone_e164 = r.caller_phone)
  and not exists (select 1 from public.nour_block_list b where b.phone_e164 = r.caller_phone)
group by r.caller_phone
having count(*) >= 4
   and bool_and(coalesce(r.duration_seconds, 0) < 10)
   and bool_and(r.outcome = 'dropped')
order by calls_7d desc, longest_secs asc;

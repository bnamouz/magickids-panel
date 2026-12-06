-- Which stages of the MOXO test a family added to a prepaid ADHD assessment: both (without medication, then with
-- medication) or the first one alone. Null when no MOXO test was added, and for requests made before the choice
-- existed (those were priced for both stages).
alter table public.adhd_payment_requests
 add column moxo_stages text check (moxo_stages in ('both','first')),
 add constraint adhd_payment_requests_moxo_stages_need_moxo check (moxo_stages is null or moxo);

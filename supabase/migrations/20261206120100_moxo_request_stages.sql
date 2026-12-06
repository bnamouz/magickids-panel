-- Which stages of the MOXO test a paying family asked for: both (without medication, then with medication)
-- or the first one alone. Null for requests through Maccabi and for requests made before the question existed.
alter table public.moxo_requests add column stages text check (stages in ('both','first'));

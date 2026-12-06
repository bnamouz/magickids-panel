-- The MOXO test at the institute has two stages (without medication, then with medication).
-- A family without Maccabi Sheli pays ₪944 for both, or ₪472 for the first stage alone:
-- a third fixed-price payment type on /pay.
alter table public.payment_links drop constraint payment_links_category_check;
alter table public.payment_links add constraint payment_links_category_check
  check (category in ('home_moxo','clinic_moxo','clinic_moxo_first','therapy','abroad','class','home_visit_phone','other','prescription'));

alter table public.payment_links drop constraint payment_links_parent_rule;
alter table public.payment_links add constraint payment_links_parent_rule
  check (source <> 'parent' or (note is null
     and (redacted_at is not null or (name is not null and child_name is not null and phone is not null))
     and case when category in ('home_moxo','clinic_moxo') then amount_agorot=94400
              when category='clinic_moxo_first' then amount_agorot=47200
              else amount_agorot between 100 and 500000 end));

create or replace function public.stage3_parent_checkout(p_key uuid, p_category text, p_name text, p_child_name text,
  p_phone text, p_language text, p_amount integer, p_hash text, p_reference text)
returns uuid language plpgsql security invoker set search_path = public as $$
declare link_id uuid;
begin
  insert into public.payment_links(idempotency_key,category,name,child_name,phone,language,amount_agorot,token_hash)
    values(p_key,p_category,p_name,p_child_name,p_phone,p_language,
      case when p_category in ('home_moxo','clinic_moxo') then 94400
           when p_category='clinic_moxo_first' then 47200 else p_amount end,p_hash) returning id into link_id;
  if public.stage3_checkout(link_id,p_hash,p_reference) is distinct from 'started' then
    raise exception 'stage3_parent_checkout_failed';
  end if;
  return link_id;
end $$;

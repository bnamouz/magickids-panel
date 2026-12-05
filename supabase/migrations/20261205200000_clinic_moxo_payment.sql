-- MOXO at the institute without Maccabi Sheli is paid in full on /pay: a second fixed-price
-- payment type beside the home test (₪944 = ₪800 + VAT). Nothing else about payment links changes.
alter table public.payment_links drop constraint payment_links_category_check;
alter table public.payment_links add constraint payment_links_category_check
  check (category in ('home_moxo','clinic_moxo','therapy','abroad','class','home_visit_phone','other','prescription'));

-- The parent-source rule, unchanged except that both MOXO types carry the fixed amount.
do $$
declare rule text;
begin
  select conname into strict rule from pg_constraint
   where conrelid = 'public.payment_links'::regclass and contype = 'c'
     and pg_get_constraintdef(oid) like '%home_moxo%' and pg_get_constraintdef(oid) like '%94400%';
  execute format('alter table public.payment_links drop constraint %I', rule);
end $$;
alter table public.payment_links add constraint payment_links_parent_rule
  check (source <> 'parent' or (note is null
     and (redacted_at is not null or (name is not null and child_name is not null and phone is not null))
     and case when category in ('home_moxo','clinic_moxo') then amount_agorot=94400 else amount_agorot between 100 and 500000 end));

create or replace function public.stage3_parent_checkout(p_key uuid, p_category text, p_name text, p_child_name text,
  p_phone text, p_language text, p_amount integer, p_hash text, p_reference text)
returns uuid language plpgsql security invoker set search_path = public as $$
declare link_id uuid;
begin
  insert into public.payment_links(idempotency_key,category,name,child_name,phone,language,amount_agorot,token_hash)
    values(p_key,p_category,p_name,p_child_name,p_phone,p_language,
      case when p_category in ('home_moxo','clinic_moxo') then 94400 else p_amount end,p_hash) returning id into link_id;
  if public.stage3_checkout(link_id,p_hash,p_reference) is distinct from 'started' then
    raise exception 'stage3_parent_checkout_failed';
  end if;
  return link_id;
end $$;

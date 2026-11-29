-- Sign-up is open in Supabase Auth, and two outside accounts registered
-- themselves in October. Until the dashboard setting is switched off, and as a
-- backstop afterwards, refuse to create an auth account unless the email already
-- belongs to an active row in staff_users.
-- To add a staff member: insert them into staff_users first, then create or
-- invite the auth account.
-- Safe to run more than once. To undo: drop the trigger and the function.

create or replace function public.block_non_staff_signup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is not null and exists (
    select 1
    from public.staff_users s
    where lower(s.email) = lower(new.email)
      and s.is_active
  ) then
    return new;
  end if;
  raise exception 'Sign-ups are closed: this email is not on the staff list'
    using errcode = '42501';
end;
$$;

revoke execute on function public.block_non_staff_signup() from public, anon, authenticated;

drop trigger if exists block_non_staff_signup on auth.users;
create trigger block_non_staff_signup
  before insert on auth.users
  for each row execute function public.block_non_staff_signup();

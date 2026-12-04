-- Run on a disposable migrated database as its migration role.
-- Fixtures belong in a transaction, never in a hosted profile directory.
begin;

do $$
begin
  if has_any_column_privilege('anon', 'public.profiles', 'select') then
    raise exception 'anonymous role can read at least one profiles column';
  end if;

  if has_column_privilege('authenticated', 'public.profiles', 'email', 'select') then
    raise exception 'authenticated role can read profiles.email';
  end if;

  if not exists (
    select 1
      from pg_policies
     where schemaname = 'public'
       and tablename = 'profiles'
       and policyname = 'Authenticated users can view public profile fields'
       and 'authenticated' = any(roles)
       and cmd = 'SELECT'
  ) then
    raise exception 'authenticated profile directory policy is missing';
  end if;
end;
$$;

set local role authenticated;
select id, username, username_lower, public_key, active_public_key_id,
       has_public_key, has_private_key_backup, updated_at
  from public.profiles
 limit 0;

do $$
begin
  begin
    perform email from public.profiles limit 0;
    raise exception 'Profile email unexpectedly readable';
  exception
    when insufficient_privilege then null;
  end;
end;
$$;
reset role;

set local role anon;
do $$
begin
  begin
    perform username from public.profiles limit 0;
    raise exception 'Anonymous profile access unexpectedly allowed';
  exception
    when insufficient_privilege then null;
  end;
end;
$$;
reset role;

rollback;

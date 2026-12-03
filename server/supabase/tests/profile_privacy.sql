-- Run after applying the profile privacy migration.
-- This verifies the grants PostgREST uses for authenticated and anonymous clients.
do $$
begin
  if has_column_privilege('authenticated', 'public.profiles', 'email', 'select') then
    raise exception 'authenticated role can still select profiles.email';
  end if;

  if has_column_privilege('anon', 'public.profiles', 'email', 'select') then
    raise exception 'anon role can still select profiles.email';
  end if;

  if not has_column_privilege('authenticated', 'public.profiles', 'username', 'select') then
    raise exception 'authenticated role cannot select public profile username';
  end if;

  if has_table_privilege('anon', 'public.profiles', 'select') then
    raise exception 'anon role can still select from profiles';
  end if;

  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'profiles'
      and policyname = 'Authenticated users can view public profile fields'
      and 'authenticated' = any(roles)
  ) then
    raise exception 'authenticated profile directory policy is missing';
  end if;
end;
$$;

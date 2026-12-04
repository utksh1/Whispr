-- Apply only after the compatible client is live and old wildcard readers are retired.
-- Keep profile directory fields readable but exclude private email from client roles.
revoke select on table public.profiles from public, anon, authenticated;

-- Table-level and column-level grants are independent. Clear previous grants
-- before allowing only the explicitly supported directory projection.
do $$
declare
  profile_columns text;
begin
  select string_agg(quote_ident(attname), ', ' order by attnum)
    into profile_columns
    from pg_attribute
   where attrelid = 'public.profiles'::regclass and attnum > 0 and not attisdropped;

  execute format(
    'revoke select (%s) on table public.profiles from public, anon, authenticated',
    profile_columns
  );
end;
$$;

grant select (
  id,
  username,
  username_lower,
  public_key,
  active_public_key_id,
  has_public_key,
  has_private_key_backup,
  updated_at
) on table public.profiles to authenticated;

drop policy if exists "Public profiles are viewable by everyone" on public.profiles;
drop policy if exists "Authenticated users can view public profile fields" on public.profiles;
create policy "Authenticated users can view public profile fields"
  on public.profiles
  for select
  to authenticated
  using (true);

-- Reject unexpected inherited permissions rather than silently disclosing email.
do $$
begin
  if has_any_column_privilege('anon', 'public.profiles', 'select')
    or has_column_privilege('authenticated', 'public.profiles', 'email', 'select') then
    raise exception 'Unexpected inherited profile read privileges remain';
  end if;
end;
$$;

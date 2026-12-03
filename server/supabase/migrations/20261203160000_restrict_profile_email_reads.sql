-- Keep profile directory fields readable while preventing authenticated clients
-- from selecting the private email column through PostgREST.
revoke select on table public.profiles from anon, authenticated;
revoke select (email) on table public.profiles from anon, authenticated;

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
create policy "Authenticated users can view public profile fields"
  on public.profiles
  for select
  to authenticated
  using (true);

-- Additive only: ship before the client projection changes and the grant cutover.
-- Existing installations and the public-key rotation migration can coexist.
alter table public.profiles
  add column if not exists public_key text;

-- Populate the compatibility field only from the profile's own active key.
-- Keep any previously stored value when no matching key is available.
update public.profiles as profile
set public_key = key.public_key,
    has_public_key = true
from public.user_keys as key
where key.id = profile.active_public_key_id
  and key.user_id = profile.id
  and key.is_active
  and key.revoked_at is null
  and (profile.public_key is null or profile.public_key = '');

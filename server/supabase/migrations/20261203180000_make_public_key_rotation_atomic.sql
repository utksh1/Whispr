-- Align the key table with the client key identifier before introducing the RPC.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'user_keys' and column_name = 'id'
  ) and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'user_keys' and column_name = 'key_id'
  ) then
    alter table public.user_keys rename column id to key_id;
  end if;
end;
$$;

alter table public.user_keys
  add column if not exists key_id text,
  add column if not exists username text,
  add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'user_keys' and column_name = 'id'
  ) then
    execute 'update public.user_keys set key_id = id where key_id is null';
  end if;
end;
$$;

alter table public.user_keys
  alter column key_id set not null;

create unique index if not exists user_keys_key_id_uidx
  on public.user_keys (key_id);

alter table public.profiles
  add column if not exists public_key text not null default '',
  add column if not exists has_public_key boolean not null default false;

-- Repair any old pointer whose key record still exists, and clear stale pointers.
update public.profiles as profile
set public_key = key.public_key,
    has_public_key = true
from public.user_keys as key
where profile.active_public_key_id = key.key_id
  and profile.id = key.user_id;

update public.profiles as profile
set active_public_key_id = null,
    public_key = '',
    has_public_key = false
where coalesce(profile.active_public_key_id, '') <> ''
  and not exists (
    select 1
    from public.user_keys as key
    where key.key_id = profile.active_public_key_id
      and key.user_id = profile.id
  );

create or replace function public.validate_active_public_key()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  key_owner uuid;
  key_value text;
begin
  if coalesce(new.active_public_key_id, '') = '' then
    if coalesce(new.public_key, '') <> '' or coalesce(new.has_public_key, false) then
      raise exception 'active_public_key_required';
    end if;
    new.has_public_key := false;
    return new;
  end if;

  select user_id, public_key
    into key_owner, key_value
    from public.user_keys
    where key_id = new.active_public_key_id;

  if not found or key_owner <> new.id or key_value <> new.public_key then
    raise exception 'active_public_key_mismatch';
  end if;

  new.has_public_key := true;
  return new;
end;
$$;

drop trigger if exists validate_active_public_key on public.profiles;
create trigger validate_active_public_key
  before insert or update of active_public_key_id, public_key, has_public_key
  on public.profiles
  for each row execute function public.validate_active_public_key();

create or replace function public.rotate_public_key(p_key_id text, p_public_key text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  current_user_id uuid := auth.uid();
  current_username text;
  existing_owner uuid;
  existing_public_key text;
  changed_rows integer;
  profile_result jsonb;
begin
  if current_user_id is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;

  if p_key_id is null or length(trim(p_key_id)) = 0
    or p_public_key is null or length(trim(p_public_key)) = 0 then
    raise exception 'invalid_public_key';
  end if;

  -- Serialize rotations for one account. A failed later statement rolls the whole
  -- function transaction back, including revocation of the previous active key.
  select username
    into current_username
    from public.profiles
    where id = current_user_id
    for update;

  if not found then
    raise exception 'profile_not_found';
  end if;

  select user_id, public_key
    into existing_owner, existing_public_key
    from public.user_keys
    where key_id = p_key_id
    for update;

  -- A key identifier refers to immutable material, including after rotation.
  if found and (existing_owner is distinct from current_user_id
    or existing_public_key is distinct from p_public_key) then
    raise exception 'public_key_id_in_use';
  end if;

  update public.user_keys
  set is_active = false,
      revoked_at = coalesce(revoked_at, now()),
      updated_at = now()
  where user_id = current_user_id
    and is_active = true
    and key_id <> p_key_id;

  insert into public.user_keys (
    key_id, user_id, username, public_key, is_active, revoked_at, updated_at
  ) values (
    p_key_id, current_user_id, current_username, p_public_key, true, null, now()
  )
  on conflict (key_id) do update
    set username = excluded.username,
        is_active = true,
        revoked_at = null,
        updated_at = now()
    -- Enforce the same invariant even if the initially absent ID was inserted
    -- by a concurrent transaction before this statement reached the index.
    where public.user_keys.user_id = excluded.user_id
      and public.user_keys.public_key = excluded.public_key;

  get diagnostics changed_rows = row_count;
  if changed_rows = 0 then
    raise exception 'public_key_id_in_use';
  end if;

  update public.profiles
  set public_key = p_public_key,
      active_public_key_id = p_key_id,
      has_public_key = true,
      updated_at = now()
  where id = current_user_id;

  select jsonb_build_object(
    'id', id,
    'username', username,
    'username_lower', username_lower,
    'public_key', public_key,
    'active_public_key_id', active_public_key_id,
    'has_public_key', has_public_key,
    'has_private_key_backup', has_private_key_backup,
    'updated_at', updated_at
  )
  into profile_result
  from public.profiles
  where id = current_user_id;

  return profile_result;
end;
$$;

revoke all on function public.rotate_public_key(text, text) from public, anon;
grant execute on function public.rotate_public_key(text, text) to authenticated;

-- Browser clients may read published keys, but all key writes must go through
-- the atomic RPC. Profile updates remain available only for backup metadata.
revoke insert, update, delete on table public.user_keys from anon, authenticated;
revoke update on table public.profiles from authenticated;
grant update (has_private_key_backup, updated_at) on table public.profiles to authenticated;

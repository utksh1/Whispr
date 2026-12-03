-- Bootstrap the legacy Supabase contract used by client/src/lib/supabase-chat.js.
-- Additive/idempotent because remote schema state may have been manually changed.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  username_lower text not null,
  email text,
  public_key text not null default '',
  active_public_key_id text,
  has_public_key boolean not null default false,
  has_private_key_backup boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_username_length check (char_length(username) >= 3)
);

alter table public.profiles add column if not exists username_lower text;
alter table public.profiles add column if not exists email text;
alter table public.profiles add column if not exists public_key text not null default '';
alter table public.profiles add column if not exists active_public_key_id text;
alter table public.profiles add column if not exists has_public_key boolean not null default false;
alter table public.profiles add column if not exists has_private_key_backup boolean not null default false;
alter table public.profiles add column if not exists created_at timestamptz not null default now();
alter table public.profiles add column if not exists updated_at timestamptz not null default now();
update public.profiles set username_lower = lower(username) where username_lower is null;
alter table public.profiles alter column username_lower set not null;
create unique index if not exists profiles_username_lower_uidx on public.profiles (username_lower);

create table if not exists public.user_keys (
  key_id text primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  username text not null,
  public_key text not null,
  is_active boolean not null default true,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Older app schema used `id`; retain compatibility while making key_id the client contract.
alter table public.user_keys add column if not exists key_id text;
alter table public.user_keys add column if not exists username text;
alter table public.user_keys add column if not exists updated_at timestamptz not null default now();
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'user_keys' and column_name = 'id'
  ) then
    execute 'alter table public.user_keys alter column id set default gen_random_uuid()::text';
  end if;
end;
$$;
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  base_username text;
  candidate_username text;
  suffix text;
begin
  base_username := lower(regexp_replace(coalesce(
    new.raw_user_meta_data->>'username',
    new.raw_user_meta_data->>'preferred_username',
    new.raw_user_meta_data->>'full_name',
    new.raw_user_meta_data->>'name',
    split_part(coalesce(new.email, new.id::text), '@', 1),
    'whispr-user'
  ), '[^a-zA-Z0-9]+', '-', 'g'));
  base_username := trim(both '-' from base_username);
  if base_username is null or char_length(base_username) < 3 then
    base_username := 'whispr-user';
  end if;
  candidate_username := left(base_username, 24);
  suffix := right(replace(new.id::text, '-', ''), 6);
  while exists (select 1 from public.profiles p where p.username_lower = lower(candidate_username) and p.id <> new.id) loop
    candidate_username := left(base_username, 24) || '-' || suffix;
    suffix := right(replace(gen_random_uuid()::text, '-', ''), 6);
  end loop;
  insert into public.profiles (id, username, username_lower, email)
  values (new.id, candidate_username, lower(candidate_username), new.email)
  on conflict (id) do update set email = excluded.email, updated_at = now();
  return new;
end;
$$;

create or replace function public.assign_user_key_id()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.key_id is null then
    new.key_id := new.id;
  end if;
  return new;
end;
$$;

create trigger assign_user_key_id_before_insert
before insert on public.user_keys
for each row execute procedure public.assign_user_key_id();



create table if not exists public.private_key_backups (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  ciphertext text not null,
  salt text not null,
  iv text not null,
  version text not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_key text not null,
  participant_ids uuid[] not null,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  receiver_id uuid not null references public.profiles(id) on delete cascade,
  sender_username text not null,
  receiver_username text not null,
  sender_key_id text,
  receiver_key_id text,
  ciphertext text not null,
  nonce text not null,
  salt text not null,
  version text not null,
  tampered boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.messages add column if not exists conversation_key text;
alter table public.messages add column if not exists participant_ids uuid[] not null default '{}';
alter table public.messages add column if not exists sender_id uuid references public.profiles(id) on delete cascade;
alter table public.messages add column if not exists receiver_id uuid references public.profiles(id) on delete cascade;
alter table public.messages add column if not exists sender_username text not null default '';
alter table public.messages add column if not exists receiver_username text not null default '';
alter table public.messages add column if not exists sender_key_id text;
alter table public.messages add column if not exists receiver_key_id text;
alter table public.messages add column if not exists ciphertext text not null default '';
alter table public.messages add column if not exists nonce text not null default '';
alter table public.messages add column if not exists salt text not null default '';
alter table public.messages add column if not exists version text not null default '';
alter table public.messages add column if not exists tampered boolean not null default false;
alter table public.messages add column if not exists created_at timestamptz not null default now();

create index if not exists messages_conversation_created_idx on public.messages (conversation_key, created_at);
create index if not exists messages_sender_idx on public.messages (sender_id);
create index if not exists messages_receiver_idx on public.messages (receiver_id);

alter table public.profiles enable row level security;
alter table public.user_keys enable row level security;
alter table public.private_key_backups enable row level security;
alter table public.messages enable row level security;

drop policy if exists "Public profiles are viewable by everyone" on public.profiles;
create policy "Public profiles are viewable by everyone" on public.profiles for select to authenticated using (true);
drop policy if exists "Users can insert their own profile" on public.profiles;
create policy "Users can insert their own profile" on public.profiles for insert to authenticated with check (auth.uid() = id);
drop policy if exists "Users can update own profile" on public.profiles;
create policy "Users can update own profile" on public.profiles for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "User keys are viewable by everyone" on public.user_keys;
create policy "User keys are viewable by everyone" on public.user_keys for select to authenticated using (true);
drop policy if exists "Users can manage their own keys" on public.user_keys;
create policy "Users can manage their own keys" on public.user_keys for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users can manage their own backups" on public.private_key_backups;
create policy "Users can manage their own backups" on public.private_key_backups for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users can view messages in their conversations" on public.messages;
create policy "Users can view messages in their conversations" on public.messages for select to authenticated using (auth.uid() = sender_id or auth.uid() = receiver_id);
drop policy if exists "Users can insert messages into their conversations" on public.messages;
create policy "Users can insert messages into their conversations" on public.messages for insert to authenticated with check (auth.uid() = sender_id);
drop policy if exists "messages_delete_participants" on public.messages;
create policy "messages_delete_participants" on public.messages for delete to authenticated using (auth.uid() = sender_id or auth.uid() = receiver_id);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  base_username text;
  candidate_username text;
  suffix text;
begin
  base_username := lower(regexp_replace(coalesce(
    new.raw_user_meta_data->>'username',
    new.raw_user_meta_data->>'preferred_username',
    new.raw_user_meta_data->>'full_name',
    new.raw_user_meta_data->>'name',
    split_part(coalesce(new.email, new.id::text), '@', 1),
    'whispr-user'
  ), '[^a-zA-Z0-9]+', '-', 'g'));
  base_username := trim(both '-' from base_username);
  if base_username is null or char_length(base_username) < 3 then
    base_username := 'whispr-user';
  end if;
  candidate_username := left(base_username, 24);
  suffix := right(replace(new.id::text, '-', ''), 6);
  while exists (select 1 from public.profiles p where p.username_lower = lower(candidate_username) and p.id <> new.id) loop
    candidate_username := left(base_username, 24) || '-' || suffix;
    suffix := right(replace(gen_random_uuid()::text, '-', ''), 6);
  end loop;
  insert into public.profiles (id, username, username_lower, email)
  values (new.id, candidate_username, lower(candidate_username), new.email)
  on conflict (id) do update set email = excluded.email, updated_at = now();
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute procedure public.handle_new_user();

notify pgrst, 'reload schema';

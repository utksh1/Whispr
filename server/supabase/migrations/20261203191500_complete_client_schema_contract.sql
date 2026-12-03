-- Complete the client-facing columns omitted by the initial legacy migrations.
alter table public.profiles add column if not exists public_key text not null default '';
alter table public.messages add column if not exists sender_username text not null default '';
alter table public.messages add column if not exists receiver_username text not null default '';
alter table public.messages add column if not exists sender_key_id text;
alter table public.messages add column if not exists receiver_key_id text;
alter table public.messages add column if not exists tampered boolean not null default false;
alter table public.messages add column if not exists conversation_key text;
alter table public.messages add column if not exists participant_ids uuid[] not null default '{}';
alter table public.messages add column if not exists receiver_id uuid references public.profiles(id) on delete cascade;

-- The legacy table's primary key is `id`; current client upserts by `key_id`.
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
    execute 'update public.user_keys set key_id = id where key_id is null';
  end if;
end;
$$;
create unique index if not exists user_keys_key_id_uidx on public.user_keys (key_id);

create index if not exists messages_conversation_created_idx on public.messages (conversation_key, created_at);
create index if not exists messages_sender_idx on public.messages (sender_id);
create index if not exists messages_receiver_idx on public.messages (receiver_id);

notify pgrst, 'reload schema';

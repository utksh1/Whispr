-- A 1:1 message's participants are derived from sender_id and receiver_id.
-- Do not trust participant_ids, conversation_key, or usernames supplied by a browser.
alter table public.messages
  add column if not exists receiver_id uuid references public.profiles(id) on delete cascade,
  add column if not exists sender_username text,
  add column if not exists receiver_username text;

-- The old conversation FK was renamed during the client-schema migration.
-- New messages use the canonical conversation_key instead.
alter table public.messages
  alter column conversation_id_old drop not null;

create or replace function public.prepare_message_participants()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.sender_id is null or new.receiver_id is null then
    raise exception 'message_participants_required';
  end if;

  if new.sender_id = new.receiver_id then
    raise exception 'message_self_send_not_allowed';
  end if;

  select username
    into new.sender_username
    from public.profiles
    where id = new.sender_id;

  if not found then
    raise exception 'message_sender_not_found';
  end if;

  select username
    into new.receiver_username
    from public.profiles
    where id = new.receiver_id;

  if not found then
    raise exception 'message_receiver_not_found';
  end if;

  new.conversation_key :=
    least(new.sender_id::text, new.receiver_id::text)
    || '_'
    || greatest(new.sender_id::text, new.receiver_id::text);
  new.participant_ids := array[new.sender_id, new.receiver_id];
  -- Canonical sends are never attached to a legacy conversations row.
  new.conversation_id_old := null;

  return new;
end;
$$;

drop trigger if exists prepare_message_participants on public.messages;
create trigger prepare_message_participants
  before insert on public.messages
  for each row execute function public.prepare_message_participants();

drop policy if exists "Users can insert messages into their conversations" on public.messages;
drop policy if exists "Authenticated participants can insert messages" on public.messages;

create policy "Authenticated participants can insert messages"
  on public.messages
  for insert
  to authenticated
  with check (
    sender_id = (select auth.uid())
    and receiver_id is not null
    and sender_id <> receiver_id
    and participant_ids = array[sender_id, receiver_id]
    and conversation_key =
      least(sender_id::text, receiver_id::text)
      || '_'
      || greatest(sender_id::text, receiver_id::text)
    and exists (
      select 1
      from public.profiles as sender
      where sender.id = messages.sender_id
        and sender.username = messages.sender_username
    )
    and exists (
      select 1
      from public.profiles as receiver
      where receiver.id = messages.receiver_id
        and receiver.username = messages.receiver_username
    )
  );

-- Keep the April SELECT policy for pre-existing, legacy conversation rows.
-- Canonical sends have no legacy conversation FK, so the sender needs this
-- policy for INSERT ... RETURNING, and both participants need it for reads.
drop policy if exists "Authenticated participants can read canonical messages" on public.messages;
create policy "Authenticated participants can read canonical messages"
  on public.messages
  for select
  to authenticated
  using (
    conversation_id_old is null
    and receiver_id is not null
    and ((select auth.uid()) = sender_id or (select auth.uid()) = receiver_id)
  );

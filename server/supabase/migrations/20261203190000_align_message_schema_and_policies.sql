-- Canonical 1:1 message representation used by the browser client.
alter table public.messages
  add column if not exists receiver_id uuid references public.profiles(id) on delete cascade,
  add column if not exists sender_username text,
  add column if not exists receiver_username text,
  add column if not exists conversation_key text,
  add column if not exists participant_ids uuid[] not null default '{}';

-- Retain the old conversation FK for historical rows, but new writes use
-- conversation_key and no longer need to supply conversation_id_old.
alter table public.messages
  alter column conversation_id_old drop not null;

-- Backfill the canonical pair metadata from the old conversation relation.
-- The legacy FK and original row remain intact for audit/recovery.
update public.messages as message
set receiver_id = case
      when message.sender_id = conversation.user_a_id then conversation.user_b_id
      else conversation.user_a_id
    end,
    conversation_key =
      least(
        message.sender_id::text,
        (case
          when message.sender_id = conversation.user_a_id then conversation.user_b_id
          else conversation.user_a_id
        end)::text
      )
      || '_'
      || greatest(
        message.sender_id::text,
        (case
          when message.sender_id = conversation.user_a_id then conversation.user_b_id
          else conversation.user_a_id
        end)::text
      ),
    participant_ids = array[
      message.sender_id,
      case
        when message.sender_id = conversation.user_a_id then conversation.user_b_id
        else conversation.user_a_id
      end
    ],
    sender_username = sender.username,
    receiver_username = receiver.username
from public.conversations as conversation,
     public.profiles as sender,
     public.profiles as receiver
where message.conversation_id_old = conversation.id
  and sender.id = message.sender_id
  and (
    conversation.user_a_id = message.sender_id
    or conversation.user_b_id = message.sender_id
  )
  and receiver.id = case
    when message.sender_id = conversation.user_a_id then conversation.user_b_id
    else conversation.user_a_id
  end;

create index if not exists messages_conversation_created_idx
  on public.messages (conversation_key, created_at);

create index if not exists messages_sender_created_idx
  on public.messages (sender_id, created_at);

create index if not exists messages_receiver_created_idx
  on public.messages (receiver_id, created_at);

-- The canonical participant columns now govern message reads and deletes.
drop policy if exists "Users can view messages in their conversations" on public.messages;
drop policy if exists "messages_select_participants" on public.messages;
create policy "Authenticated participants can view messages"
  on public.messages
  for select
  to authenticated
  using (sender_id = (select auth.uid()) or receiver_id = (select auth.uid()));

drop policy if exists "messages_delete_sender" on public.messages;
drop policy if exists "messages_delete_participants" on public.messages;
create policy "Authenticated participants can delete messages"
  on public.messages
  for delete
  to authenticated
  using (sender_id = (select auth.uid()) or receiver_id = (select auth.uid()));

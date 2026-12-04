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

-- Deleting a chat hides its currently visible messages for the caller only.
-- The recipient's ciphertext and messages sent after this operation are untouched.
create table if not exists public.message_history_hides (
  account_id uuid not null references public.profiles(id) on delete cascade,
  message_id uuid not null references public.messages(id) on delete cascade,
  hidden_at timestamptz not null default now(),
  primary key (account_id, message_id)
);
create index if not exists message_history_hides_message_idx
  on public.message_history_hides (message_id);
alter table public.message_history_hides enable row level security;
revoke all on public.message_history_hides from public, anon, authenticated;
grant select on public.message_history_hides to authenticated;
create policy "Accounts can view only their own message hides"
  on public.message_history_hides for select to authenticated
  using (account_id = (select auth.uid()));

drop policy if exists "Users can view messages in their conversations" on public.messages;
drop policy if exists "messages_select_participants" on public.messages;
drop policy if exists "Authenticated participants can read canonical messages" on public.messages;
create policy "Authenticated participants can view messages"
  on public.messages
  for select
  to authenticated
  using (
    (sender_id = (select auth.uid()) or receiver_id = (select auth.uid()))
    and not exists (
      select 1 from public.message_history_hides as hidden
      where hidden.message_id = messages.id and hidden.account_id = (select auth.uid())
    )
  );

drop policy if exists "messages_delete_sender" on public.messages;
drop policy if exists "messages_delete_participants" on public.messages;
drop policy if exists "Authenticated participants can delete messages" on public.messages;
revoke delete on public.messages from public, anon, authenticated;

create function public.hide_conversation_messages(peer_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
  hidden_count integer;
begin
  if caller_id is null or peer_id is null or peer_id = caller_id then
    raise exception 'invalid_conversation';
  end if;
  insert into public.message_history_hides (account_id, message_id)
  select caller_id, message.id from public.messages as message
  where (message.sender_id = caller_id and message.receiver_id = peer_id)
     or (message.sender_id = peer_id and message.receiver_id = caller_id)
  on conflict (account_id, message_id) do nothing;
  get diagnostics hidden_count = row_count;
  return hidden_count;
end;
$$;
revoke all on function public.hide_conversation_messages(uuid) from public, anon, authenticated;
grant execute on function public.hide_conversation_messages(uuid) to authenticated;

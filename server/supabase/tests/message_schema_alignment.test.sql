begin;

select plan(5);

select has_column(
  'public',
  'messages',
  'receiver_id',
  'messages has an explicit recipient identity'
);

select has_column(
  'public',
  'messages',
  'conversation_key',
  'messages has a canonical conversation key'
);

select has_column(
  'public',
  'messages',
  'participant_ids',
  'messages retains canonical participant metadata'
);

select ok(
  exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'messages'
      and policyname = 'Authenticated participants can view messages'
      and qual ilike '%sender_id%'
      and qual ilike '%receiver_id%'
  )
  and exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'messages'
      and policyname = 'Authenticated participants can delete messages'
      and qual ilike '%sender_id%'
      and qual ilike '%receiver_id%'
  ),
  'message SELECT and DELETE policies use canonical sender and recipient columns'
);

select ok(
  not exists (
    select 1
    from public.messages as message
    join public.conversations as conversation
      on conversation.id = message.conversation_id_old
    where (
      conversation.user_a_id = message.sender_id
      or conversation.user_b_id = message.sender_id
    )
    and message.receiver_id is null
  ),
  'legacy messages with a valid conversation have their recipient backfilled'
);

select * from finish();
rollback;

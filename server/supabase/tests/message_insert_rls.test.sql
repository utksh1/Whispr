begin;

select plan(4);

insert into auth.users (
  id,
  aud,
  role,
  email,
  encrypted_password,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at
) values
  (
    '10000000-0000-4000-8000-000000000001',
    'authenticated',
    'authenticated',
    'whispr-rls-a@example.test',
    '',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"preferred_username":"whispr-rls-a"}'::jsonb,
    now(),
    now()
  ),
  (
    '10000000-0000-4000-8000-000000000002',
    'authenticated',
    'authenticated',
    'whispr-rls-b@example.test',
    '',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"preferred_username":"whispr-rls-b"}'::jsonb,
    now(),
    now()
  ),
  (
    '10000000-0000-4000-8000-000000000003',
    'authenticated',
    'authenticated',
    'whispr-rls-c@example.test',
    '',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"preferred_username":"whispr-rls-c"}'::jsonb,
    now(),
    now()
  );

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);

select throws_ok(
  $$
    insert into public.messages (
      sender_id, receiver_id, ciphertext, nonce, salt, version
    ) values (
      '10000000-0000-4000-8000-000000000002',
      '10000000-0000-4000-8000-000000000003',
      'cipher', 'nonce', 'salt', 'v1'
    )
  $$,
  '42501',
  'new row violates row-level security policy for table "messages"',
  'reject a forged sender that is not the authenticated user'
);

select lives_ok(
  $test$
    do $send$
    declare
      saved public.messages%rowtype;
    begin
      insert into public.messages (
        sender_id, receiver_id, ciphertext, nonce, salt, version
      ) values (
        '10000000-0000-4000-8000-000000000001',
        '10000000-0000-4000-8000-000000000002',
        'cipher', 'nonce', 'salt', 'v1'
      ) returning * into strict saved;

      if saved.id is null or saved.conversation_id_old is not null then
        raise exception 'expected a saved canonical message';
      end if;
    end
    $send$;
  $test$,
  'authenticated sender can insert and return the saved row'
);

select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000002', true);
select is(
  (
    select count(*) from public.messages
    where conversation_key =
      '10000000-0000-4000-8000-000000000001_10000000-0000-4000-8000-000000000002'
      and ciphertext = 'cipher'
  ),
  1::bigint,
  'authenticated recipient can read the canonical message'
);

reset role;

select ok(
  exists (
    select 1
    from public.messages
    where sender_id = '10000000-0000-4000-8000-000000000001'
      and receiver_id = '10000000-0000-4000-8000-000000000002'
      and sender_username = 'whispr-rls-a'
      and receiver_username = 'whispr-rls-b'
      and conversation_key =
        '10000000-0000-4000-8000-000000000001_10000000-0000-4000-8000-000000000002'
      and participant_ids = array[
        '10000000-0000-4000-8000-000000000001'::uuid,
        '10000000-0000-4000-8000-000000000002'::uuid
      ]
  ),
  'derive recipient, usernames, and conversation metadata from profile records'
);

select * from finish();
rollback;

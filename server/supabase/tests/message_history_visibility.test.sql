begin;

select plan(5);

insert into auth.users (id, aud, role, email, encrypted_password, raw_user_meta_data) values
  ('30000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
   'whispr-history-a@example.test', '', '{"preferred_username":"whispr-history-a"}'),
  ('30000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated',
   'whispr-history-b@example.test', '', '{"preferred_username":"whispr-history-b"}');

insert into public.messages (id, sender_id, receiver_id, ciphertext, nonce, salt, version) values
  ('31000000-0000-4000-8000-000000000001',
   '30000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000002',
   'ciphertext-one', 'nonce', 'salt', 'v1');

set local role authenticated;
select set_config('request.jwt.claim.sub', '30000000-0000-4000-8000-000000000001', true);
select ok(public.hide_conversation_messages('30000000-0000-4000-8000-000000000002') = 1,
  'the caller can hide an existing message');
select ok(not exists (select 1 from public.messages where id = '31000000-0000-4000-8000-000000000001'),
  'the hidden message is no longer visible to the caller');
select ok(public.hide_conversation_messages('30000000-0000-4000-8000-000000000002') = 0,
  'a repeated hide does not duplicate the marker');

select set_config('request.jwt.claim.sub', '30000000-0000-4000-8000-000000000002', true);
select ok(exists (select 1 from public.messages where id = '31000000-0000-4000-8000-000000000001'),
  'the other participant still sees the message');

reset role;
insert into public.messages (id, sender_id, receiver_id, ciphertext, nonce, salt, version) values
  ('31000000-0000-4000-8000-000000000002',
   '30000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001',
   'ciphertext-two', 'nonce', 'salt', 'v1');
set local role authenticated;
select set_config('request.jwt.claim.sub', '30000000-0000-4000-8000-000000000001', true);
select ok(exists (select 1 from public.messages where id = '31000000-0000-4000-8000-000000000002'),
  'messages received after hiding the history are visible');

reset role;
select * from finish();
rollback;

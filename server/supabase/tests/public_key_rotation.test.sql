begin;

select plan(9);

insert into auth.users (
  id, aud, role, email, encrypted_password, raw_app_meta_data,
  raw_user_meta_data, created_at, updated_at
) values
  (
    '20000000-0000-4000-8000-000000000001',
    'authenticated', 'authenticated', 'whispr-key-a@example.test', '',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"preferred_username":"whispr-key-a"}'::jsonb, now(), now()
  ),
  (
    '20000000-0000-4000-8000-000000000002',
    'authenticated', 'authenticated', 'whispr-key-b@example.test', '',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"preferred_username":"whispr-key-b"}'::jsonb, now(), now()
  );

insert into public.user_keys (
  key_id, user_id, username, public_key, is_active, revoked_at, updated_at
) values (
  'bob-owned-key',
  '20000000-0000-4000-8000-000000000002',
  'whispr-key-b',
  'bob-public-key',
  true,
  null,
  now()
);

update public.profiles
set active_public_key_id = 'bob-owned-key',
    public_key = 'bob-public-key',
    has_public_key = true
where id = '20000000-0000-4000-8000-000000000002';

set local role authenticated;
select set_config('request.jwt.claim.sub', '20000000-0000-4000-8000-000000000001', true);

select lives_ok(
  $$ select public.rotate_public_key('alice-old-key', 'alice-old-public-key') $$,
  'a user can publish an initial active key'
);

select throws_ok(
  $$ select public.rotate_public_key('bob-owned-key', 'forged-public-key') $$,
  'P0001',
  'public_key_id_in_use',
  'a user cannot claim another account key identifier'
);

select lives_ok(
  $$ select public.rotate_public_key('alice-old-key', 'alice-old-public-key') $$,
  'publishing the same identifier and material is idempotent'
);

select throws_ok(
  $$ select public.rotate_public_key('alice-old-key', 'other-public-key') $$,
  'P0001',
  'public_key_id_in_use',
  'a key identifier cannot be reassigned to different material'
);

reset role;

select ok(
  exists (
    select 1
    from public.profiles
    where id = '20000000-0000-4000-8000-000000000001'
      and active_public_key_id = 'alice-old-key'
      and public_key = 'alice-old-public-key'
      and has_public_key = true
  )
  and exists (
    select 1
    from public.user_keys
    where key_id = 'alice-old-key'
      and user_id = '20000000-0000-4000-8000-000000000001'
      and is_active = true
      and revoked_at is null
  ),
  'a failed rotation leaves the previous active key and pointer unchanged'
);

select ok(
  not exists (
    select 1 from public.user_keys
    where key_id = 'bob-owned-key'
      and user_id = '20000000-0000-4000-8000-000000000001'
  ),
  'a failed rotation does not create a conflicting key record'
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '20000000-0000-4000-8000-000000000001', true);

select lives_ok(
  $$ select public.rotate_public_key('alice-new-key', 'alice-new-public-key') $$,
  'new material can be published under a fresh identifier'
);

select throws_ok(
  $$ select public.rotate_public_key('alice-old-key', 'other-public-key') $$,
  'P0001',
  'public_key_id_in_use',
  'a retired identifier cannot be reassigned to different material'
);

reset role;

select ok(
  exists (
    select 1 from public.user_keys
    where key_id = 'alice-old-key'
      and public_key = 'alice-old-public-key'
      and not is_active and revoked_at is not null
  ) and exists (
    select 1 from public.profiles
    where id = '20000000-0000-4000-8000-000000000001'
      and active_public_key_id = 'alice-new-key'
      and public_key = 'alice-new-public-key'
  ) and (
    select count(*) from public.user_keys
    where user_id = '20000000-0000-4000-8000-000000000001' and is_active
  ) = 1,
  'a rejected historical mutation preserves old material and the sole active key'
);

select * from finish();
rollback;

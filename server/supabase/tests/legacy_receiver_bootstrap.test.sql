begin;
select plan(2);

select ok(exists (
  select 1 from information_schema.columns
  where table_schema = 'public'
    and table_name = 'messages'
    and column_name = 'receiver_id'
    and data_type = 'uuid'
), 'legacy replay creates the UUID recipient column');

select ok(exists (
  select 1 from pg_policies
  where schemaname = 'public'
    and tablename = 'messages'
    and policyname = 'messages_delete_participants'
    and cmd = 'DELETE'
), 'legacy replay reaches the participant delete policy');

select * from finish();
rollback;

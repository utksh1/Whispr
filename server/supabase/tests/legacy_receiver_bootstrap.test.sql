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
  select 1
  from pg_constraint
  where contype = 'f'
    and conrelid = 'public.messages'::regclass
    and confrelid = 'public.profiles'::regclass
    and conkey = array[(
      select attnum from pg_attribute
      where attrelid = 'public.messages'::regclass and attname = 'receiver_id'
    )]
), 'recipient identity retains its profile foreign key');

select * from finish();
rollback;

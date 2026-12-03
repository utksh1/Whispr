-- Current clients insert by conversation_key and do not have the legacy UUID FK.
-- Keep existing values and the FK for historical rows, but allow new rows to omit it.
do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'messages'
      and column_name = 'conversation_id_old'
  ) then
    alter table public.messages alter column conversation_id_old drop not null;
  end if;
end;
$$;

notify pgrst, 'reload schema';

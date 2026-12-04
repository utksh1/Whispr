-- Declare the recipient column before the historical delete policy references it.
-- Idempotent for environments that already provisioned the column separately.
alter table public.messages
  add column if not exists receiver_id uuid references public.profiles(id) on delete cascade;

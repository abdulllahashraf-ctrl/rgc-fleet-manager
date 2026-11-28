-- Romana Fleet Department: monthly odometer readings and mileage
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

-- One row per vehicle per month: reading at the start and at the end of the month.
create table if not exists public.odometer (
  id text primary key default gen_random_uuid()::text,
  plate text not null,
  month text not null check (month ~ '^\d{4}-\d{2}$'),   -- e.g. 2026-11
  start_km numeric,
  end_km numeric,
  litres numeric,          -- optional: fuel litres for the month when no fuel bills are entered
  notes text,
  updated_at timestamptz not null default now(),
  unique (plate, month)
);

create index if not exists odometer_month_idx on public.odometer (month);

grant select, insert, update, delete on public.odometer to authenticated;
revoke all on public.odometer from anon;

alter table public.odometer enable row level security;
drop policy if exists members_all on public.odometer;
create policy members_all on public.odometer for all to authenticated using (public.is_member()) with check (public.is_member());

drop trigger if exists touch_odometer on public.odometer;
create trigger touch_odometer before update on public.odometer for each row execute function public.touch();

do $$ begin
  alter publication supabase_realtime add table public.odometer;
exception when duplicate_object then null; end $$;

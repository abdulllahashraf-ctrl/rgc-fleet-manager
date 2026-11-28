-- Romana Fleet Department: vehicle downtime, under-repair tracking and ETA slippage
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

-- One row each time a vehicle goes into the workshop. out_at is empty while it is still there.
create table if not exists public.repairs (
  id text primary key default gen_random_uuid()::text,
  plate text not null,
  in_at timestamptz not null,
  out_at timestamptz,
  workshop text,
  complaint text,
  promised_date date,                       -- current promised delivery date (empty = TBC)
  original_eta date,                        -- first promised date, for slippage
  eta_history jsonb not null default '[]',  -- every promised date given: [{eta, at}]
  remarks text,
  ideal_days numeric,
  odo numeric,
  source text,
  updated_at timestamptz not null default now()
);

create index if not exists repairs_plate_idx on public.repairs (plate);
create index if not exists repairs_open_idx on public.repairs (out_at) where out_at is null;

grant select, insert, update, delete on public.repairs to authenticated;
revoke all on public.repairs from anon;

alter table public.repairs enable row level security;
drop policy if exists members_all on public.repairs;
create policy members_all on public.repairs for all to authenticated using (public.is_member()) with check (public.is_member());

drop trigger if exists touch_repairs on public.repairs;
create trigger touch_repairs before update on public.repairs for each row execute function public.touch();

do $$ begin
  alter publication supabase_realtime add table public.repairs;
exception when duplicate_object then null; end $$;

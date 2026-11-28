-- Romana Fleet Department: ASM / depot route targets, and monthly fuel cost on odometer rows
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

alter table public.odometer add column if not exists fuel_cost numeric;

-- Ideal routes to cover per depot group (e.g. "DIP", "SB-Al Mulla") and the ASM responsible.
create table if not exists public.depot_targets (
  depot_group text primary key,
  asm text,
  ideal_routes int not null default 0,
  updated_at timestamptz not null default now()
);

grant select, insert, update, delete on public.depot_targets to authenticated;
revoke all on public.depot_targets from anon;
alter table public.depot_targets enable row level security;
drop policy if exists members_all on public.depot_targets;
create policy members_all on public.depot_targets for all to authenticated using (public.is_member()) with check (public.is_member());
drop trigger if exists touch_depot_targets on public.depot_targets;
create trigger touch_depot_targets before update on public.depot_targets for each row execute function public.touch();

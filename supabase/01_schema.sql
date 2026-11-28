-- RGC Fleet Manager: database setup
-- Run this whole file once in Supabase: SQL Editor -> New query -> paste -> Run.
-- Then run 02_vehicles.sql the same way.

create extension if not exists pgcrypto;

-- ---------- Tables ----------
create table if not exists public.vehicles (
  id text primary key default gen_random_uuid()::text,
  plate text not null unique,
  code text, type text, category text, make text, model text, year int,
  chassis text, fuel_type text, shutters int, gps text, company text,
  depot text, coordinator text, driver text, fleet_no text,
  ownership text, lessor text, status text default 'Active',
  odo numeric, next_svc_km numeric,
  reg_exp date, ins_exp date, permit_exp date,
  notes text,
  updated_at timestamptz not null default now()
);

create table if not exists public.jobs (
  id text primary key default gen_random_uuid()::text,
  plate text not null, date date not null,
  kind text, vendor text, odo numeric, cost numeric,
  pr text, po text, status text, description text,
  updated_at timestamptz not null default now()
);

create table if not exists public.fuel (
  id text primary key default gen_random_uuid()::text,
  plate text not null, date date not null,
  litres numeric, amount numeric not null, odo numeric,
  mode text, station text, ref text,
  updated_at timestamptz not null default now()
);

create table if not exists public.fines (
  id text primary key default gen_random_uuid()::text,
  plate text not null, date date not null,
  authority text, tc text, ticket text, offence text, driver text,
  amount numeric not null, points int, status text,
  updated_at timestamptz not null default now()
);

-- People allowed into the app. Also the reminder email list.
create table if not exists public.team (
  email text primary key,
  name text,
  receives_reminders boolean not null default true,
  added_at timestamptz not null default now()
);

create table if not exists public.settings (
  id int primary key default 1 check (id = 1),
  reminder_days int not null default 30
);
insert into public.settings (id) values (1) on conflict do nothing;

create index if not exists jobs_plate_idx on public.jobs (plate);
create index if not exists fuel_plate_idx on public.fuel (plate);
create index if not exists fines_plate_idx on public.fines (plate);

-- ---------- Access rules ----------
-- Only people whose login email is on the team list can read or change anything.
create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.team
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

-- The very first person to sign in becomes the first team member.
create or replace function public.claim_first_admin() returns boolean
language plpgsql security definer set search_path = public as $$
declare e text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if e = '' then return false; end if;
  if exists (select 1 from public.team) then return public.is_member(); end if;
  insert into public.team (email, name) values (e, null);
  return true;
end;
$$;

revoke all on function public.claim_first_admin() from anon;
grant execute on function public.claim_first_admin() to authenticated;
grant execute on function public.is_member() to authenticated;

do $$
declare t text;
begin
  foreach t in array array['vehicles','jobs','fuel','fines','team','settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists members_all on public.%I', t);
    execute format('create policy members_all on public.%I for all to authenticated using (public.is_member()) with check (public.is_member())', t);
  end loop;
end $$;

-- The app talks to these tables as a signed-in user; rules above still apply.
grant select, insert, update, delete on public.vehicles, public.jobs, public.fuel, public.fines, public.team, public.settings to authenticated;
revoke all on public.vehicles, public.jobs, public.fuel, public.fines, public.team, public.settings from anon;

-- ---------- Keep updated_at current ----------
create or replace function public.touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end; $$;

do $$
declare t text;
begin
  foreach t in array array['vehicles','jobs','fuel','fines'] loop
    execute format('drop trigger if exists touch_%I on public.%I', t, t);
    execute format('create trigger touch_%I before update on public.%I for each row execute function public.touch()', t, t);
  end loop;
end $$;

-- ---------- Live updates between users ----------
do $$
declare t text;
begin
  foreach t in array array['vehicles','jobs','fuel','fines','team'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- RGC Fleet Manager: permits, expenses and tyres
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

-- Permits and documents: any number per vehicle, each with its own expiry.
create table if not exists public.documents (
  id text primary key default gen_random_uuid()::text,
  plate text not null,
  doc_type text not null,
  doc_no text, authority text,
  issue_date date, expiry date not null,
  cost numeric, notes text,
  updated_at timestamptz not null default now()
);

-- Other vehicle expenses (Salik, parking, lease rent, fees, car wash, etc.).
create table if not exists public.expenses (
  id text primary key default gen_random_uuid()::text,
  plate text not null, date date not null,
  category text, description text,
  amount numeric not null, ref text, paid_by text,
  updated_at timestamptz not null default now()
);

-- Tyre fitments: one row per tyre fitted.
create table if not exists public.tyres (
  id text primary key default gen_random_uuid()::text,
  plate text not null, date date not null,
  position text, serial_no text, brand text, size text,
  fitted_km numeric, prev_change_date date, prev_change_km numeric,
  cost numeric, vendor text, notes text,
  updated_at timestamptz not null default now()
);

-- Tyre services: puncture, balancing, alignment, rotation, etc.
create table if not exists public.tyre_events (
  id text primary key default gen_random_uuid()::text,
  plate text not null, date date not null,
  km numeric, event text, position text, serial_no text,
  vendor text, cost numeric, notes text,
  updated_at timestamptz not null default now()
);

create index if not exists documents_plate_idx on public.documents (plate);
create index if not exists documents_expiry_idx on public.documents (expiry);
create index if not exists expenses_plate_idx on public.expenses (plate);
create index if not exists tyres_plate_idx on public.tyres (plate);
create index if not exists tyre_events_plate_idx on public.tyre_events (plate);

grant select, insert, update, delete on public.documents, public.expenses, public.tyres, public.tyre_events to authenticated;
revoke all on public.documents, public.expenses, public.tyres, public.tyre_events from anon;

do $$
declare t text;
begin
  foreach t in array array['documents','expenses','tyres','tyre_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists members_all on public.%I', t);
    execute format('create policy members_all on public.%I for all to authenticated using (public.is_member()) with check (public.is_member())', t);
    execute format('drop trigger if exists touch_%I on public.%I', t, t);
    execute format('create trigger touch_%I before update on public.%I for each row execute function public.touch()', t, t);
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

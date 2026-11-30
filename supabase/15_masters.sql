-- Romana Fleet Department: Masters.
-- Depots, permit types, expense categories (with sub-categories) and workshops live in one master list that only
-- admins change. Vehicle master details (plate, depot, type, ...) can only be changed by admins; coordinators'
-- screens can still update a vehicle's status and odometer. Permits and expenses must use a type / category from
-- the masters (no free "Other").
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

create table if not exists public.master_items (
  id text primary key default gen_random_uuid()::text,
  kind text not null check (kind in ('depot','permit_type','expense_cat','workshop')),
  name text not null check (btrim(name) <> ''),
  parent text,                          -- expense sub-category: its main category
  sort int,
  active boolean not null default true,
  updated_at timestamptz not null default now()
);
create unique index if not exists master_items_unique on public.master_items (kind, coalesce(parent, ''), lower(btrim(name)));

grant select, insert, update, delete on public.master_items to authenticated;
revoke all on public.master_items from anon;
do $$ begin execute 'grant all on public.master_items to service_role'; exception when undefined_object then null; end $$;
alter table public.master_items enable row level security;
drop policy if exists members_read on public.master_items;
drop policy if exists admins_write on public.master_items;
create policy members_read on public.master_items for select to authenticated using (public.is_member());
create policy admins_write on public.master_items for all to authenticated using (public.is_admin()) with check (public.is_admin());

do $$ begin
  execute 'drop trigger if exists touch_master_items on public.master_items';
  execute 'create trigger touch_master_items before update on public.master_items for each row execute function public.touch()';
  execute 'drop trigger if exists log_master_items on public.master_items';
  execute 'create trigger log_master_items after insert or update or delete on public.master_items for each row execute function public.log_change()';
  begin execute 'alter publication supabase_realtime add table public.master_items'; exception when duplicate_object or undefined_object then null; end;
end $$;

-- Starting lists (the lists the app used until now, without "Other").
insert into public.master_items (kind, name, parent, sort) values
('depot', 'DIP', null, 1),
('depot', 'DIP Plant', null, 2),
('depot', 'Al Mulla', null, 3),
('depot', 'Abu Dhabi', null, 4),
('depot', 'Sharjah', null, 5),
('depot', 'Ajman', null, 6),
('depot', 'Logistics', null, 7),
('depot', 'Manama', null, 8),
('depot', 'HO', null, 9),
('depot', 'Al Ain', null, 10),
('depot', 'Ruwais', null, 11),
('depot', 'Kovilakam', null, 12),
('depot', 'Fujairah', null, 13),
('permit_type', 'Registration (Mulkiya)', null, 1),
('permit_type', 'Insurance', null, 2),
('permit_type', 'RTA permit', null, 3),
('permit_type', 'ITC permit', null, 4),
('permit_type', 'Dubai Municipality permit', null, 5),
('permit_type', 'Food / water transport permit', null, 6),
('permit_type', 'Civil Defence', null, 7),
('permit_type', 'Port / airport pass', null, 8),
('permit_type', 'Advertisement permit', null, 9),
('permit_type', 'Salik tag', null, 10),
('permit_type', 'Darb tag', null, 11),
('expense_cat', 'Mechanical', null, 1),
('expense_cat', 'Engine', 'Mechanical', 1),
('expense_cat', 'Exhaust', 'Mechanical', 2),
('expense_cat', 'Belt', 'Mechanical', 3),
('expense_cat', 'All Pulleys', 'Mechanical', 4),
('expense_cat', 'Fuel Pump', 'Mechanical', 5),
('expense_cat', 'Electrical', null, 2),
('expense_cat', 'Bulb', 'Electrical', 1),
('expense_cat', 'Horn', 'Electrical', 2),
('expense_cat', 'Alternator', 'Electrical', 3),
('expense_cat', 'Sensors', 'Electrical', 4),
('expense_cat', 'Starter Motor', 'Electrical', 5),
('expense_cat', 'Ignition System', 'Electrical', 6),
('expense_cat', 'Cooling System', null, 3),
('expense_cat', 'Radiator', 'Cooling System', 1),
('expense_cat', 'Reserve Tank', 'Cooling System', 2),
('expense_cat', 'Fan', 'Cooling System', 3),
('expense_cat', 'Coolant', 'Cooling System', 4),
('expense_cat', 'AC', null, 4),
('expense_cat', 'Compressor', 'AC', 1),
('expense_cat', 'Condenser', 'AC', 2),
('expense_cat', 'Drier', 'AC', 3),
('expense_cat', 'AC Filter', 'AC', 4),
('expense_cat', 'AC Pipe', 'AC', 5),
('expense_cat', 'Battery', null, 5),
('expense_cat', 'Suspension', null, 6),
('expense_cat', 'Leaf Work', 'Suspension', 1),
('expense_cat', 'Consumables', null, 7),
('expense_cat', 'All Oil Top Up', 'Consumables', 1),
('expense_cat', 'Body Repair', null, 8),
('expense_cat', 'Shutter', 'Body Repair', 1),
('expense_cat', 'Painting', 'Body Repair', 2),
('expense_cat', 'Denting', 'Body Repair', 3),
('expense_cat', 'Other Body Works', 'Body Repair', 4),
('expense_cat', 'Side Mirror', 'Body Repair', 5),
('expense_cat', 'Seat Belt', 'Body Repair', 6),
('expense_cat', 'Welding', 'Body Repair', 7),
('expense_cat', 'Headlight, Brake Light', 'Body Repair', 8),
('expense_cat', 'Foot Step', 'Body Repair', 9),
('expense_cat', 'Cabin Repair', 'Body Repair', 10),
('expense_cat', 'Seat Work', 'Body Repair', 11),
('expense_cat', 'Floor Work', 'Body Repair', 12),
('expense_cat', 'Periodic Maintenance', null, 9),
('expense_cat', 'Oil Change', 'Periodic Maintenance', 1),
('expense_cat', 'Fuel', null, 10),
('expense_cat', 'Recovery', null, 11),
('expense_cat', 'Tire Purchase', null, 12),
('expense_cat', 'All tire and tube purchase', 'Tire Purchase', 1),
('expense_cat', 'Tire Puncture', null, 13),
('expense_cat', 'Tire and Tube Puncture', 'Tire Puncture', 1),
('expense_cat', 'Tire Services', null, 14),
('expense_cat', 'Tire Change', 'Tire Services', 1),
('expense_cat', 'Tire Fitting', 'Tire Services', 2),
('expense_cat', 'Wheel Alignment', 'Tire Services', 3),
('expense_cat', 'Balancing', 'Tire Services', 4),
('expense_cat', 'Air Filling', 'Tire Services', 5),
('expense_cat', 'Site Work', 'Tire Services', 6),
('expense_cat', 'Routine Maintenance', null, 15),
('expense_cat', 'Air Filter', 'Routine Maintenance', 1),
('expense_cat', 'Transmission Work', null, 16),
('expense_cat', 'Gear Oil', 'Transmission Work', 1),
('expense_cat', 'Gear Work', 'Transmission Work', 2),
('expense_cat', 'Differential Work', 'Transmission Work', 3),
('expense_cat', 'Propeller Shaft', 'Transmission Work', 4),
('expense_cat', 'Clutch Work', null, 17),
('expense_cat', 'All Clutch related work', 'Clutch Work', 1),
('expense_cat', 'Washing Expenses', null, 18),
('expense_cat', 'All type of vehicle wash', 'Washing Expenses', 1),
('expense_cat', 'Steering Work', null, 19),
('expense_cat', 'All works related to Steering', 'Steering Work', 1),
('expense_cat', 'Hydraulic Work', null, 20),
('expense_cat', 'All hydraulic pipes related to trucks and forklifts', 'Hydraulic Work', 1),
('expense_cat', 'Parking Expense', null, 21),
('expense_cat', 'Rental Expense', null, 22),
('expense_cat', 'Entry pass', null, 23),
('expense_cat', 'Freezone Entry', 'Entry pass', 1),
('expense_cat', 'Adhoc Expenses', null, 24),
('expense_cat', 'Salik', 'Adhoc Expenses', 1),
('expense_cat', 'Fire Extinguisher', 'Adhoc Expenses', 2),
('expense_cat', 'Typing Charges', null, 25),
('expense_cat', 'Vehicle Renewal', null, 26),
('expense_cat', 'Vehicle Passing', null, 27),
('expense_cat', 'Vehicle Transfer', null, 28),
('expense_cat', 'Vehicle Cancellation', null, 29),
('expense_cat', 'Permit', null, 30),
('expense_cat', 'Traffic Fine', null, 31),
('expense_cat', 'Shutter Repair', null, 32),
('expense_cat', 'Passing Repair', null, 33),
('expense_cat', 'Labour', null, 34)
on conflict do nothing;
-- Workshops already used in repairs and workshop jobs.
insert into public.master_items (kind, name, sort)
select 'workshop', w, row_number() over (order by w) from (
  select distinct btrim(workshop) as w from public.repairs where coalesce(btrim(workshop), '') <> ''
  union select distinct btrim(vendor) from public.jobs where coalesce(btrim(vendor), '') <> '') x
on conflict do nothing;

-- Who may change master data: admins, the server (service role) and direct database maintenance.
create or replace function public.master_ok() returns boolean
language sql stable security definer set search_path = public as $$
  select (coalesce(auth.jwt() ->> 'email', '') = '' and coalesce(auth.jwt() ->> 'role', '') not in ('authenticated', 'anon'))  -- SQL editor / maintenance
      or coalesce(auth.jwt() ->> 'role', '') = 'service_role'                                                            -- server jobs
      or public.is_admin();
$$;

-- Vehicles: only admins add vehicles or change their master details. Others may change status and odometer only.
create or replace function public.vehicles_master_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.master_ok() then return new; end if;
  if tg_op = 'INSERT' then raise exception 'Only admins can add vehicles (Masters -> Vehicles)' using errcode = '42501'; end if;
  if (to_jsonb(new) - array['status','odo','updated_at']) is distinct from (to_jsonb(old) - array['status','odo','updated_at']) then
    raise exception 'Vehicle details can only be changed by admins in Masters -> Vehicles' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists vehicles_master_guard on public.vehicles;
create trigger vehicles_master_guard before insert or update on public.vehicles for each row execute function public.vehicles_master_guard();

-- Team (coordinators and their depots) and routes are already admin-only.

-- Permits: the type must be one of the permit types in Masters.
create or replace function public.documents_type_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.doc_type is not distinct from old.doc_type then return new; end if;
  if not exists (select 1 from public.master_items where kind = 'permit_type' and active and name = new.doc_type) then
    raise exception 'Permit type "%" is not in Masters -> Permit types', coalesce(new.doc_type, '(blank)') using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists documents_type_guard on public.documents;
create trigger documents_type_guard before insert or update on public.documents for each row execute function public.documents_type_guard();

-- Expenses: category and sub-category must come from Masters -> Expense categories
-- (for Permit, the sub-category is one of the permit types).
create or replace function public.expenses_cat_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.category is not distinct from old.category and new.sub_category is not distinct from old.sub_category then return new; end if;
  if not exists (select 1 from public.master_items where kind = 'expense_cat' and parent is null and active and name = new.category) then
    raise exception 'Expense category "%" is not in Masters -> Expense categories', coalesce(new.category, '(blank)') using errcode = '23514';
  end if;
  if coalesce(btrim(new.sub_category), '') <> '' and not exists (
      select 1 from public.master_items where active and (
        (kind = 'expense_cat' and parent = new.category and name = new.sub_category) or
        (new.category = 'Permit' and kind = 'permit_type' and name = new.sub_category))) then
    raise exception 'Sub-category "%" is not under % in Masters -> Expense categories', new.sub_category, new.category using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists expenses_cat_guard on public.expenses;
create trigger expenses_cat_guard before insert or update on public.expenses for each row execute function public.expenses_cat_guard();

-- Rename a master item and update every record that uses it, in one go (admins only).
create or replace function public.rename_master(p_id text, p_name text) returns int
language plpgsql security definer set search_path = public as $$
declare m public.master_items; nm text := btrim(p_name); n int := 0; c int;
begin
  if not public.master_ok() then raise exception 'Only admins can change masters' using errcode = '42501'; end if;
  select * into m from public.master_items where id = p_id;
  if m is null then raise exception 'Not found'; end if;
  if nm = '' or nm = m.name then return 0; end if;
  update public.master_items set name = nm where id = p_id;
  if m.kind = 'depot' then
    update public.vehicles set depot = nm where depot = m.name; get diagnostics c = row_count; n := n + c;
    update public.routes set depot = nm where depot = m.name; get diagnostics c = row_count; n := n + c;
    update public.handovers set depot = nm where depot = m.name;
    update public.team set depots = array_replace(depots, m.name, nm) where m.name = any(depots);
  elsif m.kind = 'permit_type' then
    update public.documents set doc_type = nm where doc_type = m.name; get diagnostics c = row_count; n := n + c;
    update public.expenses set sub_category = nm where category = 'Permit' and sub_category = m.name; get diagnostics c = row_count; n := n + c;
  elsif m.kind = 'expense_cat' and m.parent is null then
    update public.master_items set parent = nm where kind = 'expense_cat' and parent = m.name;
    update public.expenses set category = nm where category = m.name; get diagnostics c = row_count; n := n + c;
    update public.jobs set lines = (select jsonb_agg(case when e ->> 'cat' = m.name then jsonb_set(e, '{cat}', to_jsonb(nm)) else e end) from jsonb_array_elements(lines) e)
     where jsonb_typeof(lines) = 'array' and lines @> jsonb_build_array(jsonb_build_object('cat', m.name)); get diagnostics c = row_count; n := n + c;
  elsif m.kind = 'expense_cat' then
    update public.expenses set sub_category = nm where category = m.parent and sub_category = m.name; get diagnostics c = row_count; n := n + c;
  elsif m.kind = 'workshop' then
    update public.repairs set workshop = nm where workshop = m.name; get diagnostics c = row_count; n := n + c;
    update public.jobs set vendor = nm where vendor = m.name; get diagnostics c = row_count; n := n + c;
  end if;
  return n;
end;
$$;
grant execute on function public.rename_master(text, text) to authenticated;

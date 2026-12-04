-- Romana Fleet Department: handover types, lease replacement vehicles and the expense lock.
-- Handover types (a coordinator enters, an admin approves; nothing below happens before approval):
--   User change           the vehicle goes from one user to another (as before).
--   Send for repair       service, accident repair or vehicle passing. Opens a workshop entry. For a lease vehicle
--                         (company Al Bahar, Dollar or Abdul Malik) the temporary vehicle the leasing company gives
--                         can be entered; on approval it is added to the vehicle list as "Temporary".
--   Return from repair    closes the workshop entry; the temporary vehicle goes back ("Returned").
--   Permanent replacement the leasing company replaces a lease vehicle for good: the old one becomes "Replaced",
--                         the new one joins the fleet in its place, so the vehicle count stays the same.
-- Temporary, Returned and Replaced vehicles are not counted in the fleet (like Sold).
-- Expense lock: while a temporary vehicle replaces a lease vehicle, fuel and running expenses are booked on the temporary
-- vehicle only; the original takes them again from the day it comes back. (The handover and return days take both.)
-- Workshop jobs and the original's own permit, renewal, passing or fine costs are not locked.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

alter table public.handovers add column if not exists kind text not null default 'User change';
alter table public.handovers add column if not exists reason text;
alter table public.handovers add column if not exists workshop text;
alter table public.handovers add column if not exists temp_plate text;
alter table public.handovers add column if not exists temp_make text;
alter table public.handovers add column if not exists temp_model text;
alter table public.handovers add column if not exists new_plate text;
alter table public.handovers add column if not exists new_make text;
alter table public.handovers add column if not exists new_model text;
alter table public.handovers add column if not exists new_odo numeric;
alter table public.vehicles add column if not exists replaced_by text;
alter table public.vehicles add column if not exists replaces text;

-- one row per replacement period: original_plate was away, temp_plate was used instead
create table if not exists public.vehicle_swaps (
  id text primary key default gen_random_uuid()::text,
  original_plate text not null,
  temp_plate text not null,
  from_date date not null,
  to_date date,                       -- empty while the temporary vehicle is still in use
  reason text,
  lessor text,
  handover_id text,
  return_handover_id text,
  updated_at timestamptz not null default now()
);
create index if not exists vehicle_swaps_orig_idx on public.vehicle_swaps (upper(btrim(original_plate)));
create index if not exists vehicle_swaps_temp_idx on public.vehicle_swaps (upper(btrim(temp_plate)));
alter table public.vehicle_swaps enable row level security;
grant select on public.vehicle_swaps to authenticated;
revoke all on public.vehicle_swaps from anon;
do $$ begin execute 'grant all on public.vehicle_swaps to service_role'; exception when others then null; end $$;
drop policy if exists members_read on public.vehicle_swaps;
create policy members_read on public.vehicle_swaps for select to authenticated using (public.is_member());
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') and not exists (
    select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'vehicle_swaps') then
    execute 'alter publication supabase_realtime add table public.vehicle_swaps';
  end if;
end $$;

create or replace function public.is_lease_company(c text) returns boolean language sql immutable as $$
  select upper(btrim(coalesce(c, ''))) in ('AL BAHAR', 'DOLLAR', 'ABDUL MALIK');
$$;

-- Check a handover before it is saved: what each type needs.
create or replace function public.handovers_kind_check() returns trigger
language plpgsql security definer set search_path = public as $$
declare v public.vehicles;
begin
  new.kind := coalesce(nullif(btrim(new.kind), ''), 'User change');
  if new.kind not in ('User change', 'Send for repair', 'Return from repair', 'Permanent replacement') then
    raise exception 'Unknown handover type %', new.kind;
  end if;
  select * into v from public.vehicles where upper(btrim(plate)) = upper(btrim(new.plate));
  if new.kind = 'Send for repair' then
    if coalesce(new.reason, '') not in ('Service', 'Accident repair', 'Vehicle passing') then
      raise exception 'Choose why the vehicle is going: service, accident repair or vehicle passing';
    end if;
    if coalesce(btrim(new.temp_plate), '') <> '' and found and not public.is_lease_company(v.company) then
      raise exception 'Only lease vehicles (Al Bahar, Dollar, Abdul Malik) get a temporary vehicle';
    end if;
  elsif new.kind = 'Permanent replacement' then
    if found and not public.is_lease_company(v.company) then
      raise exception 'Only lease vehicles (Al Bahar, Dollar, Abdul Malik) are replaced by the leasing company';
    end if;
    if coalesce(btrim(new.new_plate), '') = '' then raise exception 'Enter the plate of the new vehicle'; end if;
  end if;
  if new.kind <> 'Send for repair' then new.temp_plate := null; new.temp_make := null; new.temp_model := null; end if;
  if new.kind <> 'Permanent replacement' then new.new_plate := null; new.new_make := null; new.new_model := null; new.new_odo := null; end if;
  new.temp_plate := nullif(upper(btrim(new.temp_plate)), '');
  new.new_plate := nullif(upper(btrim(new.new_plate)), '');
  return new;
end;
$$;
drop trigger if exists handovers_kind_check on public.handovers;
create trigger handovers_kind_check before insert or update on public.handovers for each row execute function public.handovers_kind_check();

-- On approval: apply the handover to the fleet.
create or replace function public.handovers_apply() returns trigger
language plpgsql security definer set search_path = public as $$
declare v public.vehicles; t public.vehicles; nv public.vehicles; d timestamptz; sw public.vehicle_swaps; lessor_name text;
begin
  if not (new.status = 'Approved' and (tg_op = 'INSERT' or old.status is distinct from 'Approved')) then return new; end if;
  select * into v from public.vehicles where upper(btrim(plate)) = upper(btrim(new.plate));
  if not found then return new; end if;
  d := (new.date::timestamp + time '08:00') at time zone 'Asia/Dubai';
  lessor_name := initcap(lower(v.company));

  if new.kind = 'User change' then
    if coalesce(btrim(new.to_name), '') <> '' then update public.vehicles set driver = btrim(new.to_name) where id = v.id; end if;
    perform public.record_km(new.plate, new.date, new.odo);

  elsif new.kind = 'Send for repair' then
    perform public.record_km(new.plate, new.date, new.odo);
    if not exists (select 1 from public.repairs where upper(btrim(plate)) = upper(btrim(v.plate)) and out_at is null) then
      insert into public.repairs (plate, in_at, workshop, complaint, odo, source, remarks)
      values (v.plate, d, coalesce(nullif(btrim(new.workshop), ''), case when public.is_lease_company(v.company) then lessor_name end),
              new.reason || coalesce(': ' || nullif(btrim(new.remarks), ''), ''), new.odo, 'Handover', 'From handover ' || new.id);
    end if;
    update public.vehicles set status = 'In workshop' where id = v.id;
    if new.temp_plate is not null then
      select * into t from public.vehicles where upper(btrim(plate)) = new.temp_plate;
      if found and t.status not in ('Temporary', 'Returned') then
        raise exception 'Vehicle % is already in the fleet list, so it cannot be added as a temporary vehicle', new.temp_plate;
      end if;
      if exists (select 1 from public.vehicle_swaps where upper(btrim(temp_plate)) = new.temp_plate and to_date is null) then
        raise exception 'Temporary vehicle % is already in use for another vehicle', new.temp_plate;
      end if;
      if found then
        update public.vehicles set status = 'Temporary', depot = v.depot, coordinator = v.coordinator, company = v.company,
          type = v.type, make = coalesce(new.temp_make, t.make), model = coalesce(new.temp_model, t.model),
          ownership = 'Leased', lessor = lessor_name, notes = 'Temporary vehicle for ' || v.plate || ' from ' || to_char(new.date, 'DD Mon YYYY')
        where id = t.id;
      else
        insert into public.vehicles (plate, type, make, model, company, depot, coordinator, ownership, lessor, status, notes, category, fuel_type)
        values (new.temp_plate, v.type, new.temp_make, new.temp_model, v.company, v.depot, v.coordinator, 'Leased', lessor_name, 'Temporary',
                'Temporary vehicle for ' || v.plate || ' from ' || to_char(new.date, 'DD Mon YYYY'), v.category, v.fuel_type);
      end if;
      insert into public.vehicle_swaps (original_plate, temp_plate, from_date, reason, lessor, handover_id)
      values (v.plate, new.temp_plate, new.date, new.reason, lessor_name, new.id);
    end if;

  elsif new.kind = 'Return from repair' then
    perform public.record_km(new.plate, new.date, new.odo);
    update public.repairs set out_at = greatest(d, in_at) where upper(btrim(plate)) = upper(btrim(v.plate)) and out_at is null;
    update public.vehicles set status = 'Active' where id = v.id and status in ('In workshop', 'Off-road');
    for sw in select * from public.vehicle_swaps where upper(btrim(original_plate)) = upper(btrim(v.plate)) and to_date is null loop
      update public.vehicle_swaps set to_date = greatest(new.date, sw.from_date), return_handover_id = new.id where id = sw.id;
      update public.vehicles set status = 'Returned', notes = coalesce(notes, '') || ' · returned ' || to_char(new.date, 'DD Mon YYYY')
       where upper(btrim(plate)) = upper(btrim(sw.temp_plate)) and status = 'Temporary';
    end loop;

  elsif new.kind = 'Permanent replacement' then
    perform public.record_km(new.plate, new.date, new.odo);
    -- the old vehicle leaves; its open workshop entry and any temporary vehicle end today
    update public.repairs set out_at = greatest(d, in_at) where upper(btrim(plate)) = upper(btrim(v.plate)) and out_at is null;
    for sw in select * from public.vehicle_swaps where upper(btrim(original_plate)) = upper(btrim(v.plate)) and to_date is null loop
      update public.vehicle_swaps set to_date = greatest(new.date, sw.from_date), return_handover_id = new.id where id = sw.id;
      if upper(btrim(sw.temp_plate)) <> new.new_plate then
        update public.vehicles set status = 'Returned' where upper(btrim(plate)) = upper(btrim(sw.temp_plate)) and status = 'Temporary';
      end if;
    end loop;
    update public.vehicles set status = 'Replaced', replaced_by = new.new_plate,
      notes = coalesce(notes || ' · ', '') || 'Replaced by ' || new.new_plate || ' on ' || to_char(new.date, 'DD Mon YYYY') where id = v.id;
    select * into nv from public.vehicles where upper(btrim(plate)) = new.new_plate;
    if found and nv.status not in ('Temporary', 'Returned') then
      raise exception 'Vehicle % is already in the fleet list', new.new_plate;
    end if;
    if found then
      update public.vehicles set status = 'Active', replaces = v.plate, depot = v.depot, coordinator = v.coordinator, company = v.company,
        type = v.type, category = v.category, fuel_type = v.fuel_type, ownership = 'Leased', lessor = lessor_name, driver = v.driver,
        make = coalesce(new.new_make, nv.make), model = coalesce(new.new_model, nv.model), odo = coalesce(new.new_odo, nv.odo),
        notes = 'Replaces ' || v.plate || ' from ' || to_char(new.date, 'DD Mon YYYY')
      where id = nv.id;
    else
      insert into public.vehicles (plate, type, make, model, company, depot, coordinator, ownership, lessor, status, notes, category, fuel_type, driver, odo, replaces)
      values (new.new_plate, v.type, new.new_make, new.new_model, v.company, v.depot, v.coordinator, 'Leased', lessor_name, 'Active',
              'Replaces ' || v.plate || ' from ' || to_char(new.date, 'DD Mon YYYY'), v.category, v.fuel_type, v.driver, new.new_odo, v.plate);
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists handovers_apply on public.handovers;
create trigger handovers_apply after insert or update on public.handovers for each row execute function public.handovers_apply();

-- Expense lock: book on the temporary vehicle while it replaces the original, and on the original otherwise.
create or replace function public.swap_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare p text := upper(btrim(new.plate)); d date := new.date; sw public.vehicle_swaps; st text;
begin
  if p is null or d is null then return new; end if;
  if coalesce(auth.jwt() ->> 'email', '') = '' and coalesce(auth.jwt() ->> 'role', '') not in ('authenticated', 'anon') then return new; end if;
  select * into sw from public.vehicle_swaps where upper(btrim(original_plate)) = p and from_date < d and (to_date is null or d < to_date) limit 1;
  -- costs of the original itself (its permit, renewal or passing fee) still go on the original while it is away
  if found and tg_table_name = 'expenses' and (to_jsonb(new) ->> 'category') in ('Permit', 'Vehicle Renewal', 'Vehicle Passing', 'Vehicle Transfer', 'Vehicle Cancellation', 'Traffic Fine') then
    return new;
  end if;
  if found then
    raise exception 'Vehicle % was with the leasing company on % (temporary vehicle %). Book this on %.', new.plate, to_char(d, 'DD Mon YYYY'), sw.temp_plate, sw.temp_plate;
  end if;
  select status into st from public.vehicles where upper(btrim(plate)) = p;
  if st in ('Temporary', 'Returned') and not exists (
      select 1 from public.vehicle_swaps where upper(btrim(temp_plate)) = p and from_date <= d and (to_date is null or d <= to_date)) then
    select * into sw from public.vehicle_swaps where upper(btrim(temp_plate)) = p order by from_date desc limit 1;
    raise exception '%', 'Temporary vehicle ' || new.plate || ' was not in use on ' || to_char(d, 'DD Mon YYYY')
      || case when sw.id is null then '' else ' (it replaced ' || sw.original_plate || ' from ' || to_char(sw.from_date, 'DD Mon YYYY') || coalesce(' to ' || to_char(sw.to_date, 'DD Mon YYYY'), '') || ')' end
      || '. Book this on the vehicle that was running.';
  end if;
  return new;
end;
$$;
do $$
declare t text;
begin
  if to_regclass('public.jobs') is not null then execute 'drop trigger if exists swap_guard on public.jobs'; end if; -- workshop jobs belong to the vehicle repaired
  foreach t in array array['fuel', 'expenses', 'tyres', 'tyre_events'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('drop trigger if exists swap_guard on public.%I', t);
    execute format('create trigger swap_guard before insert or update of plate, date on public.%I for each row execute function public.swap_guard()', t);
  end loop;
end $$;

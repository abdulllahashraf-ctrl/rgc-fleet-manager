-- Romana Fleet Department: handover changes and route rules.
-- 1. "User change" becomes "User / vehicle change" (another vehicle can take over a route).
-- 2. "Return from repair" needs the person who takes the vehicle over; on approval the vehicle is handed to them.
-- 3. New type "Temporary vehicle change": a lease vehicle already with the leasing company gets its temporary vehicle
--    late, or a different one. On approval the earlier temporary vehicle (if any) is Returned and the new one added.
-- 4. A vehicle under repair (its workshop entry covers the day), off-road, sold or replaced can never go on a route;
--    it can again from the day it is back (returned and handed over).
-- 5. Bills only on vehicles in the vehicle list. A temporary vehicle exists only after an approved handover.
-- 6. The lease lock is now on fuel only: while a temporary vehicle replaces a lease vehicle, fuel goes on the temporary
--    vehicle. Other expenses (including month-end entries) can be booked on the original.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

update public.handovers set kind = 'User / vehicle change' where kind = 'User change';
alter table public.handovers alter column kind set default 'User / vehicle change';

-- add (or re-activate) the temporary vehicle a leasing company gave for lease vehicle o, and record the replacement period
create or replace function public.add_temp_vehicle(h public.handovers, o public.vehicles, lessor_name text) returns void
language plpgsql security definer set search_path = public as $$
declare t public.vehicles;
begin
      select * into t from public.vehicles where upper(btrim(plate)) = h.temp_plate;
      if found and t.status not in ('Temporary', 'Returned') then
        raise exception 'Vehicle % is already in the fleet list, so it cannot be added as a temporary vehicle', h.temp_plate;
      end if;
      if exists (select 1 from public.vehicle_swaps where upper(btrim(temp_plate)) = h.temp_plate and to_date is null) then
        raise exception 'Temporary vehicle % is already in use for another vehicle', h.temp_plate;
      end if;
      if found then
        update public.vehicles set status = 'Temporary', depot = o.depot, coordinator = o.coordinator, company = o.company,
          type = o.type, make = coalesce(h.temp_make, t.make), model = coalesce(h.temp_model, t.model),
          ownership = 'Leased', lessor = lessor_name, notes = 'Temporary vehicle for ' || o.plate || ' from ' || to_char(h.date, 'DD Mon YYYY')
        where id = t.id;
      else
        insert into public.vehicles (plate, type, make, model, company, depot, coordinator, ownership, lessor, status, notes, category, fuel_type)
        values (h.temp_plate, o.type, h.temp_make, h.temp_model, o.company, o.depot, o.coordinator, 'Leased', lessor_name, 'Temporary',
                'Temporary vehicle for ' || o.plate || ' from ' || to_char(h.date, 'DD Mon YYYY'), o.category, o.fuel_type);
      end if;
      insert into public.vehicle_swaps (original_plate, temp_plate, from_date, reason, lessor, handover_id)
      values (o.plate, h.temp_plate, h.date, h.reason, lessor_name, h.id);
    end;
$$;

create or replace function public.handovers_kind_check() returns trigger
language plpgsql security definer set search_path = public as $$
declare v public.vehicles;
begin
  new.kind := coalesce(nullif(btrim(new.kind), ''), 'User / vehicle change');
  if new.kind = 'User change' then new.kind := 'User / vehicle change'; end if;
  if new.kind not in ('User / vehicle change', 'Send for repair', 'Return from repair', 'Temporary vehicle change', 'Permanent replacement') then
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
  elsif new.kind = 'Return from repair' then
    if coalesce(btrim(new.to_name), '') = '' then raise exception 'Enter who takes the vehicle over now that it is back'; end if;
  elsif new.kind = 'Temporary vehicle change' then
    if found and not public.is_lease_company(v.company) then
      raise exception 'Only lease vehicles (Al Bahar, Dollar, Abdul Malik) get a temporary vehicle';
    end if;
    if coalesce(btrim(new.temp_plate), '') = '' then raise exception 'Enter the plate of the temporary vehicle'; end if;
  elsif new.kind = 'Permanent replacement' then
    if found and not public.is_lease_company(v.company) then
      raise exception 'Only lease vehicles (Al Bahar, Dollar, Abdul Malik) are replaced by the leasing company';
    end if;
    if coalesce(btrim(new.new_plate), '') = '' then raise exception 'Enter the plate of the new vehicle'; end if;
  end if;
  if new.kind not in ('Send for repair', 'Temporary vehicle change') then new.temp_plate := null; new.temp_make := null; new.temp_model := null; end if;
  if new.kind <> 'Permanent replacement' then new.new_plate := null; new.new_make := null; new.new_model := null; new.new_odo := null; end if;
  new.temp_plate := nullif(upper(btrim(new.temp_plate)), '');
  new.new_plate := nullif(upper(btrim(new.new_plate)), '');
  return new;
end;
$$;
drop trigger if exists handovers_kind_check on public.handovers;
create trigger handovers_kind_check before insert or update on public.handovers for each row execute function public.handovers_kind_check();

create or replace function public.handovers_apply() returns trigger
language plpgsql security definer set search_path = public as $$
declare v public.vehicles; t public.vehicles; nv public.vehicles; d timestamptz; sw public.vehicle_swaps; lessor_name text;
begin
  if not (new.status = 'Approved' and (tg_op = 'INSERT' or old.status is distinct from 'Approved')) then return new; end if;
  select * into v from public.vehicles where upper(btrim(plate)) = upper(btrim(new.plate));
  if not found then return new; end if;
  d := (new.date::timestamp + time '08:00') at time zone 'Asia/Dubai';
  lessor_name := initcap(lower(v.company));

  if new.kind in ('User / vehicle change', 'User change') then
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
    if new.temp_plate is not null then perform public.add_temp_vehicle(new, v, lessor_name); end if;

  elsif new.kind = 'Return from repair' then
    perform public.record_km(new.plate, new.date, new.odo);
    update public.repairs set out_at = greatest(d, in_at) where upper(btrim(plate)) = upper(btrim(v.plate)) and out_at is null;
    update public.vehicles set status = 'Active' where id = v.id and status in ('In workshop', 'Off-road');
    if coalesce(btrim(new.to_name), '') <> '' then update public.vehicles set driver = btrim(new.to_name) where id = v.id; end if;
    for sw in select * from public.vehicle_swaps where upper(btrim(original_plate)) = upper(btrim(v.plate)) and to_date is null loop
      update public.vehicle_swaps set to_date = greatest(new.date, sw.from_date), return_handover_id = new.id where id = sw.id;
      update public.vehicles set status = 'Returned', notes = coalesce(notes, '') || ' · returned ' || to_char(new.date, 'DD Mon YYYY')
       where upper(btrim(plate)) = upper(btrim(sw.temp_plate)) and status = 'Temporary';
    end loop;

  elsif new.kind = 'Temporary vehicle change' then
    -- the leasing company gave a temporary vehicle late, or swapped it: the earlier one (if any) goes back today
    for sw in select * from public.vehicle_swaps where upper(btrim(original_plate)) = upper(btrim(v.plate)) and to_date is null loop
      if upper(btrim(sw.temp_plate)) = new.temp_plate then raise exception '% is already the temporary vehicle for %', new.temp_plate, v.plate; end if;
      update public.vehicle_swaps set to_date = greatest(new.date, sw.from_date), return_handover_id = new.id where id = sw.id;
      update public.vehicles set status = 'Returned', notes = coalesce(notes, '') || ' · returned ' || to_char(new.date, 'DD Mon YYYY')
       where upper(btrim(plate)) = upper(btrim(sw.temp_plate)) and status = 'Temporary';
    end loop;
    perform public.add_temp_vehicle(new, v, lessor_name);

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

create or replace function public.route_days_check() returns trigger
language plpgsql security definer set search_path = public as $$
declare cap int; n int; r public.routes; v public.vehicles; other text; rep public.repairs; st text;
begin
  select * into r from public.routes where route_no = new.route_no;
  if r is null then raise exception 'Route % is not on the route list', new.route_no using errcode = '23503'; end if;
  if not r.active then raise exception 'Route % is not active', new.route_no using errcode = '23514'; end if;
  select count(*) into n from public.route_days
   where date = new.date and route_no = new.route_no and id <> new.id;
  if n >= r.max_vehicles then
    raise exception 'Route % already has % vehicle(s) on %', new.route_no, n, new.date using errcode = '23505';
  end if;
  select route_no into other from public.route_days
   where date = new.date and upper(btrim(plate)) = upper(btrim(new.plate)) and id <> new.id limit 1;
  if other is not null then
    raise exception 'Duplicate: vehicle % is already assigned to route % on %', new.plate, other, new.date using errcode = '23505';
  end if;
  -- a vehicle under repair (workshop entry covering that day), off-road, sold or replaced cannot run a route
  select * into rep from public.repairs where upper(btrim(plate)) = upper(btrim(new.plate))
    and (in_at at time zone 'Asia/Dubai')::date <= new.date and (out_at is null or (out_at at time zone 'Asia/Dubai')::date > new.date) limit 1;
  if found then
    raise exception 'Not possible: vehicle % is under repair (in the workshop since %). It can go on a route once it is back and handed over', new.plate, to_char((rep.in_at at time zone 'Asia/Dubai')::date, 'DD Mon YYYY') using errcode = '23514';
  end if;
  select status into st from public.vehicles where upper(btrim(plate)) = upper(btrim(new.plate));
  if st in ('In workshop', 'Off-road', 'Sold', 'Replaced', 'Returned') then
    raise exception 'Not possible: vehicle % is %', new.plate, lower(st) using errcode = '23514';
  end if;
  if st = 'Temporary' and not exists (select 1 from public.vehicle_swaps where upper(btrim(temp_plate)) = upper(btrim(new.plate)) and from_date <= new.date and (to_date is null or new.date <= to_date)) then
    raise exception 'Not possible: temporary vehicle % was not in use on %', new.plate, new.date using errcode = '23514';
  end if;
  if not public.master_ok() then
    select * into v from public.vehicles where upper(btrim(plate)) = upper(btrim(new.plate));
    if found and v.depot is not null and not public.depot_ok(v.depot) then
      raise exception 'Vehicle % is under % in the vehicle list. Ask an admin to change its depot in Masters', v.plate, coalesce(v.depot, 'no depot') using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

-- Bills: the vehicle must be in the vehicle list; fuel follows the vehicle actually in use.
create or replace function public.swap_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare p text := upper(btrim(new.plate)); d date := new.date; sw public.vehicle_swaps; st text;
begin
  if p is null or p = '' then return new; end if;
  if coalesce(auth.jwt() ->> 'email', '') = '' and coalesce(auth.jwt() ->> 'role', '') not in ('authenticated', 'anon') then return new; end if;
  select status into st from public.vehicles where upper(btrim(plate)) = p;
  if not found then
    raise exception '%', 'Vehicle ' || new.plate || ' is not in the vehicle list. If it is a temporary vehicle from the leasing company, the coordinator records it in a handover (Send for repair or Temporary vehicle change) and an admin approves it first.';
  end if;
  if tg_table_name <> 'fuel' or d is null then return new; end if;
  select * into sw from public.vehicle_swaps where upper(btrim(original_plate)) = p and from_date < d and (to_date is null or d < to_date) limit 1;
  if found then
    raise exception '%', 'Vehicle ' || new.plate || ' was with the leasing company on ' || to_char(d, 'DD Mon YYYY') || ' (temporary vehicle ' || sw.temp_plate || '). Book this fuel on ' || sw.temp_plate || '.';
  end if;
  if st in ('Temporary', 'Returned') and not exists (
      select 1 from public.vehicle_swaps where upper(btrim(temp_plate)) = p and from_date <= d and (to_date is null or d <= to_date)) then
    select * into sw from public.vehicle_swaps where upper(btrim(temp_plate)) = p order by from_date desc limit 1;
    raise exception '%', 'Temporary vehicle ' || new.plate || ' was not in use on ' || to_char(d, 'DD Mon YYYY')
      || case when sw.id is null then '' else ' (it replaced ' || sw.original_plate || ' from ' || to_char(sw.from_date, 'DD Mon YYYY') || coalesce(' to ' || to_char(sw.to_date, 'DD Mon YYYY'), '') || ')' end
      || '. Book this fuel on the vehicle that was running.';
  end if;
  return new;
end;
$$;
do $$
declare t text;
begin
  foreach t in array array['fuel', 'expenses', 'jobs', 'tyres'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('drop trigger if exists swap_guard on public.%I', t);
    execute format('create trigger swap_guard before insert or update of plate, date on public.%I for each row execute function public.swap_guard()', t);
  end loop;
  if to_regclass('public.tyre_events') is not null then execute 'drop trigger if exists swap_guard on public.tyre_events'; end if;
end $$;

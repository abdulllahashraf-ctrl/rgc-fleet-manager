-- Romana Fleet Department: approved handovers update the route sheet.
--  User / vehicle change with a route: the vehicle runs that route from the handover day and becomes the route's
--    regular vehicle (what "Fill from previous day" falls back to).
--  Send for repair: the vehicle comes off its routes from that day. For a lease vehicle, its temporary vehicle takes
--    them over; for an own vehicle, give the route another vehicle with a User / vehicle change (reason: Vehicle under repair).
--  Temporary vehicle change: the new temporary vehicle takes over the earlier one's routes.
--  Return from repair: the vehicle goes back on the route entered in the handover (or on the routes its temporary
--    vehicle was running).
--  Permanent replacement: the new vehicle takes over the old one's routes.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

-- the routes a vehicle runs: its entries on that day and the routes it is the regular vehicle of
create or replace function public.routes_of(p_plate text, p_date date) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct route_no), '{}') from (
    select route_no from public.route_days where upper(btrim(plate)) = upper(btrim(p_plate)) and date = p_date
    union select route_no from public.routes where active and upper(btrim(default_plate)) = upper(btrim(p_plate))
  ) s;
$$;

-- put a vehicle on a route from a day: off any other route that day, replacing the route's vehicle (one-vehicle
-- routes), and it becomes the route's regular vehicle. Later days already entered for the route follow.
create or replace function public.assign_route(p_route text, p_plate text, p_date date) returns void
language plpgsql security definer set search_path = public as $$
declare r public.routes;
begin
  select * into r from public.routes where route_no = btrim(p_route);
  if not found then raise exception 'Route % is not on the route list', p_route; end if;
  delete from public.route_days where date >= p_date and upper(btrim(plate)) = upper(btrim(p_plate)) and route_no <> r.route_no;
  if r.max_vehicles = 1 then
    delete from public.route_days where date >= p_date and route_no = r.route_no and upper(btrim(plate)) <> upper(btrim(p_plate));
  end if;
  if not exists (select 1 from public.route_days where date = p_date and route_no = r.route_no and upper(btrim(plate)) = upper(btrim(p_plate))) then
    insert into public.route_days (date, route_no, plate, note) values (p_date, r.route_no, upper(btrim(p_plate)), 'From an approved handover');
  end if;
  update public.routes set default_plate = upper(btrim(p_plate)) where id = r.id and (r.max_vehicles = 1 or default_plate is null);
end;
$$;

create or replace function public.handovers_apply() returns trigger
language plpgsql security definer set search_path = public as $$
declare v public.vehicles; t public.vehicles; nv public.vehicles; d timestamptz; sw public.vehicle_swaps; lessor_name text; rts text[]; rt text;
begin
  if not (new.status = 'Approved' and (tg_op = 'INSERT' or old.status is distinct from 'Approved')) then return new; end if;
  select * into v from public.vehicles where upper(btrim(plate)) = upper(btrim(new.plate));
  if not found then return new; end if;
  d := (new.date::timestamp + time '08:00') at time zone 'Asia/Dubai';
  lessor_name := initcap(lower(v.company));

  if new.kind in ('User / vehicle change', 'User change') then
    if coalesce(btrim(new.to_name), '') <> '' then update public.vehicles set driver = btrim(new.to_name) where id = v.id; end if;
    perform public.record_km(new.plate, new.date, new.odo);
    if coalesce(btrim(new.route_no), '') <> '' then perform public.assign_route(new.route_no, v.plate, new.date); end if;

  elsif new.kind = 'Send for repair' then
    perform public.record_km(new.plate, new.date, new.odo);
    if not exists (select 1 from public.repairs where upper(btrim(plate)) = upper(btrim(v.plate)) and out_at is null) then
      insert into public.repairs (plate, in_at, workshop, complaint, odo, source, remarks)
      values (v.plate, d, coalesce(nullif(btrim(new.workshop), ''), case when public.is_lease_company(v.company) then lessor_name end),
              new.reason || coalesce(': ' || nullif(btrim(new.remarks), ''), ''), new.odo, 'Handover', 'From handover ' || new.id);
    end if;
    update public.vehicles set status = 'In workshop' where id = v.id;
    rts := public.routes_of(v.plate, new.date);
    delete from public.route_days where upper(btrim(plate)) = upper(btrim(v.plate)) and date >= new.date;
    if new.temp_plate is not null then
      perform public.add_temp_vehicle(new, v, lessor_name);
      foreach rt in array rts loop perform public.assign_route(rt, new.temp_plate, new.date); end loop;
    end if;

  elsif new.kind = 'Return from repair' then
    perform public.record_km(new.plate, new.date, new.odo);
    update public.repairs set out_at = greatest(d, in_at) where upper(btrim(plate)) = upper(btrim(v.plate)) and out_at is null;
    update public.vehicles set status = 'Active' where id = v.id and status in ('In workshop', 'Off-road');
    if coalesce(btrim(new.to_name), '') <> '' then update public.vehicles set driver = btrim(new.to_name) where id = v.id; end if;
    rts := '{}';
    for sw in select * from public.vehicle_swaps where upper(btrim(original_plate)) = upper(btrim(v.plate)) and to_date is null loop
      rts := rts || public.routes_of(sw.temp_plate, new.date);
      delete from public.route_days where upper(btrim(plate)) = upper(btrim(sw.temp_plate)) and date >= new.date;
    end loop;
    if coalesce(btrim(new.route_no), '') <> '' then rts := array[btrim(new.route_no)]; end if;
    for sw in select * from public.vehicle_swaps where upper(btrim(original_plate)) = upper(btrim(v.plate)) and to_date is null loop
      update public.vehicle_swaps set to_date = greatest(new.date, sw.from_date), return_handover_id = new.id where id = sw.id;
      update public.vehicles set status = 'Returned', notes = coalesce(notes, '') || ' · returned ' || to_char(new.date, 'DD Mon YYYY')
       where upper(btrim(plate)) = upper(btrim(sw.temp_plate)) and status = 'Temporary';
    end loop;
    foreach rt in array (select coalesce(array_agg(distinct x), '{}') from unnest(rts) x) loop perform public.assign_route(rt, v.plate, new.date); end loop;

  elsif new.kind = 'Temporary vehicle change' then
    -- the leasing company gave a temporary vehicle late, or swapped it: the earlier one (if any) goes back today
    rts := public.routes_of(v.plate, new.date);
    for sw in select * from public.vehicle_swaps where upper(btrim(original_plate)) = upper(btrim(v.plate)) and to_date is null loop
      rts := rts || public.routes_of(sw.temp_plate, new.date);
      delete from public.route_days where upper(btrim(plate)) = upper(btrim(sw.temp_plate)) and date >= new.date;
    end loop;
    for sw in select * from public.vehicle_swaps where upper(btrim(original_plate)) = upper(btrim(v.plate)) and to_date is null loop
      if upper(btrim(sw.temp_plate)) = new.temp_plate then raise exception '% is already the temporary vehicle for %', new.temp_plate, v.plate; end if;
      update public.vehicle_swaps set to_date = greatest(new.date, sw.from_date), return_handover_id = new.id where id = sw.id;
      update public.vehicles set status = 'Returned', notes = coalesce(notes, '') || ' · returned ' || to_char(new.date, 'DD Mon YYYY')
       where upper(btrim(plate)) = upper(btrim(sw.temp_plate)) and status = 'Temporary';
    end loop;
    perform public.add_temp_vehicle(new, v, lessor_name);
    foreach rt in array (select coalesce(array_agg(distinct x), '{}') from unnest(rts) x) loop perform public.assign_route(rt, new.temp_plate, new.date); end loop;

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
    rts := public.routes_of(v.plate, new.date);
    delete from public.route_days where upper(btrim(plate)) = upper(btrim(v.plate)) and date >= new.date;
    foreach rt in array rts loop perform public.assign_route(rt, new.new_plate, new.date); end loop;
  end if;
  return new;
end;
$$;
drop trigger if exists handovers_apply on public.handovers;
create trigger handovers_apply after insert or update on public.handovers for each row execute function public.handovers_apply();

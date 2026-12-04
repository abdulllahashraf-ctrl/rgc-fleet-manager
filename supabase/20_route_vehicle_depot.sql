-- Romana Fleet Department: a coordinator can put only vehicles of their own depots on a route.
-- One vehicle still can never be on two routes on the same day, in any depot (unique index from step 13).
-- If a vehicle is under the wrong depot, an admin changes its depot in Masters -> Vehicles.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

create or replace function public.route_days_check() returns trigger
language plpgsql security definer set search_path = public as $$
declare cap int; n int; r public.routes; v public.vehicles; other text;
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
  if not public.master_ok() then
    select * into v from public.vehicles where upper(btrim(plate)) = upper(btrim(new.plate));
    if found and v.depot is not null and not public.depot_ok(v.depot) then
      raise exception 'Vehicle % is under % in the vehicle list. Ask an admin to change its depot in Masters', v.plate, coalesce(v.depot, 'no depot') using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

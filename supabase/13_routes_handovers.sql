-- Romana Fleet Department: route availability (daily vehicle per sales route) and vehicle handover / takeover.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

-- ---------- Coordinator depots ----------
-- Empty = all depots. Admins always see everything.
alter table public.team add column if not exists depots text[];

create or replace function public.my_depots() returns text[]
language sql stable security definer set search_path = public as $$
  select depots from public.team where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''));
$$;
create or replace function public.depot_ok(d text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() or coalesce(cardinality(public.my_depots()), 0) = 0 or d = any(public.my_depots());
$$;
grant execute on function public.my_depots() to authenticated;
grant execute on function public.depot_ok(text) to authenticated;

-- ---------- Routes (fixed list, admins only) ----------
create table if not exists public.routes (
  id text primary key default gen_random_uuid()::text,
  route_no text not null unique,
  depot text,
  name text,               -- area / route name
  asm text,
  max_vehicles int not null default 1 check (max_vehicles between 1 and 5),
  active boolean not null default true,
  sort int,
  updated_at timestamptz not null default now()
);

-- ---------- Route days: which vehicle ran which route on which date ----------
create table if not exists public.route_days (
  id text primary key default gen_random_uuid()::text,
  date date not null,
  route_no text not null references public.routes(route_no) on update cascade,
  plate text not null,
  note text,
  entered_by text default (auth.jwt() ->> 'email'),
  updated_at timestamptz not null default now()
);
create index if not exists route_days_date_idx on public.route_days (date);
-- A vehicle can run only one route per day.
create unique index if not exists route_days_one_route_per_vehicle on public.route_days (date, upper(btrim(plate)));
-- The same vehicle twice on the same route is also a duplicate.
create unique index if not exists route_days_route_plate on public.route_days (date, route_no, upper(btrim(plate)));

-- A route can only take as many vehicles as its max_vehicles (1, or 2 for the Abu Dhabi exception).
create or replace function public.route_days_check() returns trigger
language plpgsql security definer set search_path = public as $$
declare cap int; n int; r public.routes;
begin
  select * into r from public.routes where route_no = new.route_no;
  if r is null then raise exception 'Route % is not on the route list', new.route_no using errcode = '23503'; end if;
  if not r.active then raise exception 'Route % is not active', new.route_no using errcode = '23514'; end if;
  select count(*) into n from public.route_days
   where date = new.date and route_no = new.route_no and id <> new.id;
  if n >= r.max_vehicles then
    raise exception 'Route % already has % vehicle(s) on %', new.route_no, n, new.date using errcode = '23505';
  end if;
  return new;
end;
$$;
drop trigger if exists route_days_check on public.route_days;
create trigger route_days_check before insert or update on public.route_days for each row execute function public.route_days_check();

-- Save one day's sheet for a set of routes in one go (so vehicles can be swapped between routes).
-- p_rows: [{"route_no":"101","plate":"12345","note":""}, {"route_no":"102","plate":""}]  (blank plate = no vehicle that day)
create or replace function public.set_route_day(p_date date, p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare rw jsonb; rt public.routes; dup text; n int;
begin
  if not public.is_member() then raise exception 'You are not on the fleet team list' using errcode = '42501'; end if;
  if p_date is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'Date and rows are required'; end if;
  for rw in select value from jsonb_array_elements(p_rows) loop
    select * into rt from public.routes where route_no = rw ->> 'route_no';
    if rt is null then raise exception 'Route % is not on the route list', rw ->> 'route_no'; end if;
    if not public.depot_ok(rt.depot) then
      raise exception 'Route % belongs to %, which is not one of your depots', rt.route_no, coalesce(rt.depot, 'no depot') using errcode = '42501';
    end if;
    if coalesce(btrim(rw ->> 'plate'), '') <> '' and not exists (select 1 from public.vehicles v where upper(btrim(v.plate)) = upper(btrim(rw ->> 'plate'))) then
      raise exception 'Vehicle % is not in the fleet list', rw ->> 'plate';
    end if;
  end loop;
  select upper(btrim(x ->> 'plate')) into dup from jsonb_array_elements(p_rows) x
   where coalesce(btrim(x ->> 'plate'), '') <> '' group by 1 having count(*) > 1 limit 1;
  if dup is not null then raise exception 'Duplicate: vehicle % is entered on more than one route', dup using errcode = '23505'; end if;
  delete from public.route_days
   where date = p_date and route_no in (select x ->> 'route_no' from jsonb_array_elements(p_rows) x);
  select format('%s already runs route %s on %s', d.plate, d.route_no, to_char(p_date, 'DD Mon YYYY')) into dup
    from public.route_days d join jsonb_array_elements(p_rows) x on upper(btrim(d.plate)) = upper(btrim(x ->> 'plate'))
   where d.date = p_date limit 1;
  if dup is not null then raise exception 'Duplicate: vehicle %', dup using errcode = '23505'; end if;
  insert into public.route_days (date, route_no, plate, note, entered_by)
  select p_date, x ->> 'route_no', upper(btrim(x ->> 'plate')), nullif(btrim(x ->> 'note'), ''), auth.jwt() ->> 'email'
    from jsonb_array_elements(p_rows) x where coalesce(btrim(x ->> 'plate'), '') <> '';
  get diagnostics n = row_count;
  return n;
end;
$$;
grant execute on function public.set_route_day(date, jsonb) to authenticated;

-- ---------- Vehicle handover / takeover ----------
create table if not exists public.handovers (
  id text primary key default gen_random_uuid()::text,
  date date not null,
  plate text not null,
  depot text,
  odo numeric,
  route_no text,
  from_name text, from_sap text,      -- who was using the vehicle
  to_name text,   to_sap text,        -- who it is handed over to
  fuel_level text,
  condition text,                      -- Good / Fair / Damaged
  remarks text,
  damages jsonb not null default '[]', -- [{"x":120,"y":80,"note":"Scratch"}] on the truck diagram
  photos jsonb not null default '[]',  -- storage paths in bucket handover-photos
  entered_by text default (auth.jwt() ->> 'email'),
  updated_at timestamptz not null default now()
);
create index if not exists handovers_plate_idx on public.handovers (plate);
create index if not exists handovers_date_idx on public.handovers (date desc);

-- ---------- Access ----------
grant select on public.routes to authenticated;
grant insert, update, delete on public.routes to authenticated;
grant select, insert, update, delete on public.route_days, public.handovers to authenticated;
revoke all on public.routes, public.route_days, public.handovers from anon;
do $$ begin
  execute 'grant all on public.routes, public.route_days, public.handovers to service_role';
exception when undefined_object then null; end $$;

alter table public.routes enable row level security;
alter table public.route_days enable row level security;
alter table public.handovers enable row level security;

drop policy if exists members_read on public.routes;
drop policy if exists admins_write on public.routes;
create policy members_read on public.routes for select to authenticated using (public.is_member());
create policy admins_write on public.routes for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Route days: everyone on the team sees all (so duplicates across depots show), coordinators
-- add / edit routes of their own depots, only admins delete.
drop policy if exists members_read on public.route_days;
drop policy if exists depot_insert on public.route_days;
drop policy if exists depot_update on public.route_days;
drop policy if exists admins_delete on public.route_days;
create policy members_read on public.route_days for select to authenticated using (public.is_member());
create policy depot_insert on public.route_days for insert to authenticated
  with check (public.is_member() and public.depot_ok((select depot from public.routes r where r.route_no = route_days.route_no)));
create policy depot_update on public.route_days for update to authenticated
  using (public.is_member() and public.depot_ok((select depot from public.routes r where r.route_no = route_days.route_no)))
  with check (public.is_member() and public.depot_ok((select depot from public.routes r where r.route_no = route_days.route_no)));
create policy admins_delete on public.route_days for delete to authenticated using (public.is_admin());

-- Handovers: coordinators see, add and edit only their depots' handovers; only admins delete.
drop policy if exists depot_read on public.handovers;
drop policy if exists depot_insert on public.handovers;
drop policy if exists depot_update on public.handovers;
drop policy if exists admins_delete on public.handovers;
create policy depot_read on public.handovers for select to authenticated using (public.is_member() and public.depot_ok(depot));
create policy depot_insert on public.handovers for insert to authenticated with check (public.is_member() and public.depot_ok(depot));
create policy depot_update on public.handovers for update to authenticated
  using (public.is_member() and public.depot_ok(depot)) with check (public.is_member() and public.depot_ok(depot));
create policy admins_delete on public.handovers for delete to authenticated using (public.is_admin());

-- updated_at, change log, live updates
do $$
declare t text;
begin
  foreach t in array array['routes','route_days','handovers'] loop
    execute format('drop trigger if exists touch_%I on public.%I', t, t);
    execute format('create trigger touch_%I before update on public.%I for each row execute function public.touch()', t, t);
    execute format('drop trigger if exists log_%I on public.%I', t, t);
    execute format('create trigger log_%I after insert or update or delete on public.%I for each row execute function public.log_change()', t, t);
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- ---------- Handover photos (private storage bucket) ----------
do $$
begin
  if to_regclass('storage.objects') is null then return; end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('handover-photos', 'handover-photos', false, 5242880, array['image/jpeg','image/png','image/webp'])
  on conflict (id) do nothing;
  execute 'drop policy if exists handover_photos_read on storage.objects';
  execute 'drop policy if exists handover_photos_insert on storage.objects';
  execute 'drop policy if exists handover_photos_update on storage.objects';
  execute 'drop policy if exists handover_photos_delete on storage.objects';
  execute $p$create policy handover_photos_read on storage.objects for select to authenticated using (bucket_id = 'handover-photos' and public.is_member())$p$;
  execute $p$create policy handover_photos_insert on storage.objects for insert to authenticated with check (bucket_id = 'handover-photos' and public.is_member())$p$;
  execute $p$create policy handover_photos_update on storage.objects for update to authenticated using (bucket_id = 'handover-photos' and public.is_member())$p$;
  execute $p$create policy handover_photos_delete on storage.objects for delete to authenticated using (bucket_id = 'handover-photos' and public.is_admin())$p$;
end $$;

-- Romana Fleet Department: handover approval and automatic monthly odometer.
-- 1. A coordinator sends a handover for approval; an admin approves it or returns it with a reason, and the
--    coordinator corrects a returned one and sends it again. On approval the vehicle's driver becomes the person
--    who took it over, and its odometer is recorded.
-- 2. Every odometer reading anywhere (approved handover, workshop entry, workshop job, fuel bill, expense, tyre
--    fitting) updates the vehicle's odometer and the month's reading in Mileage: the month's end reading moves up
--    to the latest reading; a month that has no row yet starts from the previous month's end reading.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

alter table public.handovers add column if not exists status text not null default 'Pending approval';
alter table public.handovers add column if not exists approved_by text;
alter table public.handovers add column if not exists approved_at timestamptz;
alter table public.handovers add column if not exists return_note text;

-- Record one odometer reading (km) for a vehicle on a date.
create or replace function public.record_km(p_plate text, p_date date, p_km numeric) returns void
language plpgsql security definer set search_path = public as $$
declare v public.vehicles; m text; prev numeric; o public.odometer;
begin
  if p_km is null or p_km <= 0 or p_km > 2000000 or p_date is null or coalesce(btrim(p_plate), '') = '' then return; end if;
  select * into v from public.vehicles where upper(btrim(plate)) = upper(btrim(p_plate));
  if v is null then return; end if;
  -- ignore obvious typos: more than 50,000 km above the last known reading
  if v.odo is not null and p_km > v.odo + 50000 then return; end if;
  if v.odo is null or p_km > v.odo then update public.vehicles set odo = p_km where id = v.id; end if;
  m := to_char(p_date, 'YYYY-MM');
  select * into o from public.odometer where plate = v.plate and month = m;
  if o is null then
    select end_km into prev from public.odometer where plate = v.plate and month < m and end_km is not null order by month desc limit 1;
    insert into public.odometer (plate, month, start_km, end_km, notes)
    values (v.plate, m, case when prev is not null and prev <= p_km then prev end, p_km, 'Updated automatically from entries');
  elsif o.end_km is null or p_km > o.end_km then
    if o.start_km is null or p_km >= o.start_km then update public.odometer set end_km = p_km where id = o.id; end if;
  end if;
end;
$$;

create or replace function public.km_from_entry() returns trigger
language plpgsql security definer set search_path = public as $$
declare km numeric; d date;
begin
  if tg_table_name = 'repairs' then km := new.odo; d := (new.in_at at time zone 'Asia/Dubai')::date;
  elsif tg_table_name = 'tyres' then km := new.fitted_km; d := new.date;
  else km := new.odo; d := new.date; end if;
  if tg_op = 'UPDATE' then
    if tg_table_name = 'tyres' then
      if new.fitted_km is not distinct from old.fitted_km and new.date is not distinct from old.date then return new; end if;
    elsif tg_table_name = 'repairs' then
      if new.odo is not distinct from old.odo and new.in_at is not distinct from old.in_at then return new; end if;
    elsif new.odo is not distinct from old.odo and new.date is not distinct from old.date then return new; end if;
  end if;
  perform public.record_km(new.plate, d, km);
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['repairs','jobs','fuel','expenses','tyres'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    if t <> 'tyres' and not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t and column_name = 'odo') then continue; end if;
    execute format('drop trigger if exists km_from_%I on public.%I', t, t);
    execute format('create trigger km_from_%I after insert or update on public.%I for each row execute function public.km_from_entry()', t, t);
  end loop;
end $$;

-- Handovers: only admins approve; an approved handover can only be changed by an admin.
create or replace function public.handovers_approval() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Admins only approve: coordinators create and edit handovers, an admin can change nothing but the status.
  if public.is_admin() then
    if tg_op = 'INSERT' then
      raise exception 'Admins approve handovers; a coordinator records them' using errcode = '42501';
    end if;
    if old.status is distinct from 'Pending approval' or new.status not in ('Approved', 'Returned')
       or (to_jsonb(new) - 'status' - 'approved_by' - 'approved_at' - 'return_note' - 'updated_at')
          is distinct from (to_jsonb(old) - 'status' - 'approved_by' - 'approved_at' - 'return_note' - 'updated_at') then
      raise exception 'Admins can only approve or return a handover that is waiting for approval' using errcode = '42501';
    end if;
    if new.status = 'Returned' and coalesce(btrim(new.return_note), '') = '' then
      raise exception 'Give the reason for returning the handover' using errcode = '23514';
    end if;
  end if;
  if public.master_ok() then
    if new.status = 'Approved' and (tg_op = 'INSERT' or old.status is distinct from 'Approved') then
      new.approved_at := coalesce(new.approved_at, now());
      new.approved_by := coalesce(new.approved_by, auth.jwt() ->> 'email');
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status = 'Approved' then
    raise exception 'This handover is approved; only an admin can change it' using errcode = '42501';
  end if;
  -- coordinators: every save (first time or after a return) is sent for approval
  new.status := 'Pending approval'; new.approved_by := null; new.approved_at := null;
  new.return_note := case when tg_op = 'UPDATE' then old.return_note end;
  return new;
end;
$$;
drop trigger if exists handovers_approval on public.handovers;
create trigger handovers_approval before insert or update on public.handovers for each row execute function public.handovers_approval();

-- On approval: the vehicle's driver is the person who took it over, and the odometer is recorded.
create or replace function public.handovers_apply() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'Approved' and (tg_op = 'INSERT' or old.status is distinct from 'Approved') then
    if coalesce(btrim(new.to_name), '') <> '' then
      update public.vehicles set driver = btrim(new.to_name) where upper(btrim(plate)) = upper(btrim(new.plate));
    end if;
    perform public.record_km(new.plate, new.date, new.odo);
  end if;
  return new;
end;
$$;
drop trigger if exists handovers_apply on public.handovers;
create trigger handovers_apply after insert or update on public.handovers for each row execute function public.handovers_apply();

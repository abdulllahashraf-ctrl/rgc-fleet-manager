-- Fix: coordinators got "Only admins can add vehicles" when the app updated a vehicle's status or odometer.
-- The app saves with insert-or-update (upsert); Postgres checks the insert rule first, so an existing vehicle
-- must be let through here and is then checked by the update rule (only status and odometer may change).
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run.
create or replace function public.vehicles_master_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.master_ok() then return new; end if;
  if tg_op = 'INSERT' then
    if exists (select 1 from public.vehicles where id = new.id) then return new; end if; -- upsert of an existing vehicle
    raise exception 'Only admins can add vehicles (Masters -> Vehicles)' using errcode = '42501';
  end if;
  if (to_jsonb(new) - array['status','odo','updated_at']) is distinct from (to_jsonb(old) - array['status','odo','updated_at']) then
    raise exception 'Vehicle details can only be changed by admins in Masters -> Vehicles' using errcode = '42501';
  end if;
  return new;
end;
$$;

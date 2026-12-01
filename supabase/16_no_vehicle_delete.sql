-- Romana Fleet Department: vehicles can never be deleted from the app (not even by admins).
-- Retire a vehicle by setting its status to Sold. Run once in Supabase: SQL Editor -> New query -> paste -> Run.
create or replace function public.vehicles_no_delete() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- only direct database maintenance (SQL editor) may remove a vehicle
  if coalesce(auth.jwt() ->> 'email', '') <> '' or coalesce(auth.jwt() ->> 'role', '') in ('authenticated', 'anon', 'service_role') then
    raise exception 'Vehicles cannot be deleted. Set the status to Sold instead.' using errcode = '42501';
  end if;
  return old;
end;
$$;
drop trigger if exists vehicles_no_delete on public.vehicles;
create trigger vehicles_no_delete before delete on public.vehicles for each row execute function public.vehicles_no_delete();

-- Romana Fleet Department: an admin can delete a handover once it is approved or returned, to clear wrong entries.
-- A handover waiting for approval is not deleted: approve it or return it first. Deleting does not undo what an
-- approval already changed (the vehicle's driver and odometer). The handover's photos are deleted with it.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

drop policy if exists admins_delete on public.handovers;
create policy admins_delete on public.handovers for delete to authenticated
  using (public.is_admin() and status in ('Approved', 'Returned'));

create or replace function public.is_admin_uid() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select exists (
    select 1 from public.team t join auth.users u on lower(u.email) = lower(t.email)
    where u.id = auth.uid() and t.role = 'admin'
  ) or public.is_admin();
$$;
grant execute on function public.is_admin_uid() to authenticated;

do $$
begin
  if to_regclass('storage.objects') is null then return; end if;
  execute 'drop policy if exists handover_photos_delete on storage.objects';
  execute $p$create policy handover_photos_delete on storage.objects for delete to authenticated using (bucket_id = 'handover-photos' and public.is_admin_uid())$p$;
end $$;

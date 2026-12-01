-- Fix: handover photo upload refused ("new row violates row-level security policy").
-- The storage service gives the policy the signed-in user's id, not always the email, so team membership
-- is checked through the user id here. Run once in Supabase: SQL Editor -> New query -> paste -> Run.
create or replace function public.is_member_uid() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select exists (
    select 1 from public.team t join auth.users u on lower(u.email) = lower(t.email)
    where u.id = auth.uid()
  ) or public.is_member();
$$;
grant execute on function public.is_member_uid() to authenticated;

do $$
begin
  if to_regclass('storage.objects') is null then return; end if;
  execute 'drop policy if exists handover_photos_read on storage.objects';
  execute 'drop policy if exists handover_photos_insert on storage.objects';
  execute 'drop policy if exists handover_photos_update on storage.objects';
  execute $p$create policy handover_photos_read on storage.objects for select to authenticated using (bucket_id = 'handover-photos' and public.is_member_uid())$p$;
  execute $p$create policy handover_photos_insert on storage.objects for insert to authenticated with check (bucket_id = 'handover-photos' and public.is_member_uid())$p$;
  execute $p$create policy handover_photos_update on storage.objects for update to authenticated using (bucket_id = 'handover-photos' and public.is_member_uid())$p$;
end $$;

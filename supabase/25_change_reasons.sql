-- Romana Fleet Department: a reason for every User / vehicle change, from Masters -> Handover reasons.
-- Starts with Annual leave, Emergency leave and Vehicle under repair; admins add more in Masters.
-- Also: renaming a depot, workshop or reason in Masters now updates handovers too (it was refused since handovers
-- became approve-only).
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

alter table public.handovers add column if not exists change_reason text;
alter table public.master_items drop constraint if exists master_items_kind_check;
alter table public.master_items add constraint master_items_kind_check check (kind in ('depot', 'permit_type', 'expense_cat', 'workshop', 'change_reason'));
insert into public.master_items (kind, name, sort)
select 'change_reason', x.name, x.sort from (values ('Annual leave', 1), ('Emergency leave', 2), ('Vehicle under repair', 3)) as x(name, sort)
where not exists (select 1 from public.master_items m where m.kind = 'change_reason' and lower(btrim(m.name)) = lower(x.name));
create or replace function public.handovers_approval() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- a Masters rename (depot, workshop, reason) updates handovers in place
  if coalesce(current_setting('app.master_rename', true), '') = '1' then return new; end if;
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
  end if;
  if new.kind = 'User / vehicle change' then
    -- (older handovers without a reason can still be approved)
    if coalesce(btrim(new.change_reason), '') = '' and (tg_op = 'INSERT' or new.kind is distinct from old.kind) then
      raise exception 'Choose the reason for the change (annual leave, emergency leave...)';
    end if;
    if exists (select 1 from public.master_items where kind = 'change_reason')
       and not exists (select 1 from public.master_items where kind = 'change_reason' and active and name = new.change_reason)
       and (tg_op = 'INSERT' or new.change_reason is distinct from old.change_reason) then
      raise exception 'Reason "%" is not in Masters -> Handover reasons', new.change_reason using errcode = '23514';
    end if;
  else
    new.change_reason := null;
  end if;
  if new.kind = 'Send for repair' then null;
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

create or replace function public.rename_master(p_id text, p_name text) returns int
language plpgsql security definer set search_path = public as $$
declare m public.master_items; nm text := btrim(p_name); n int := 0; c int;
begin
  if not public.master_ok() then raise exception 'Only admins can change masters' using errcode = '42501'; end if;
  select * into m from public.master_items where id = p_id;
  if m is null then raise exception 'Not found'; end if;
  if nm = '' or nm = m.name then return 0; end if;
  update public.master_items set name = nm where id = p_id;
  perform set_config('app.master_rename', '1', true);
  if m.kind = 'depot' then
    update public.vehicles set depot = nm where depot = m.name; get diagnostics c = row_count; n := n + c;
    update public.routes set depot = nm where depot = m.name; get diagnostics c = row_count; n := n + c;
    update public.handovers set depot = nm where depot = m.name;
    update public.team set depots = array_replace(depots, m.name, nm) where m.name = any(depots);
  elsif m.kind = 'permit_type' then
    update public.documents set doc_type = nm where doc_type = m.name; get diagnostics c = row_count; n := n + c;
    update public.expenses set sub_category = nm where category = 'Permit' and sub_category = m.name; get diagnostics c = row_count; n := n + c;
  elsif m.kind = 'expense_cat' and m.parent is null then
    update public.master_items set parent = nm where kind = 'expense_cat' and parent = m.name;
    update public.expenses set category = nm where category = m.name; get diagnostics c = row_count; n := n + c;
    update public.jobs set lines = (select jsonb_agg(case when e ->> 'cat' = m.name then jsonb_set(e, '{cat}', to_jsonb(nm)) else e end) from jsonb_array_elements(lines) e)
     where jsonb_typeof(lines) = 'array' and lines @> jsonb_build_array(jsonb_build_object('cat', m.name)); get diagnostics c = row_count; n := n + c;
  elsif m.kind = 'expense_cat' then
    update public.expenses set sub_category = nm where category = m.parent and sub_category = m.name; get diagnostics c = row_count; n := n + c;
  elsif m.kind = 'workshop' then
    update public.repairs set workshop = nm where workshop = m.name; get diagnostics c = row_count; n := n + c;
    update public.jobs set vendor = nm where vendor = m.name; get diagnostics c = row_count; n := n + c;
    update public.handovers set workshop = nm where workshop = m.name; get diagnostics c = row_count; n := n + c;
  elsif m.kind = 'change_reason' then
    update public.handovers set change_reason = nm where change_reason = m.name; get diagnostics c = row_count; n := n + c;
  end if;
  perform set_config('app.master_rename', '', true);
  return n;
end;
$$;
grant execute on function public.rename_master(text, text) to authenticated;

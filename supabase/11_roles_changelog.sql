-- Romana Fleet Department: admin / coordinator roles and a change log of every edit
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

-- ---------- Roles ----------
alter table public.team add column if not exists role text not null default 'coordinator';
do $$ begin
  alter table public.team add constraint team_role_check check (role in ('admin','coordinator'));
exception when duplicate_object then null; end $$;

-- The first person on the team (the one who set the app up) becomes admin if there is no admin yet.
update public.team set role = 'admin'
 where email = (select email from public.team order by added_at limit 1)
   and not exists (select 1 from public.team where role = 'admin');

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.team
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and role = 'admin'
  );
$$;
grant execute on function public.is_admin() to authenticated;

create or replace function public.claim_first_admin() returns boolean
language plpgsql security definer set search_path = public as $$
declare e text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if e = '' then return false; end if;
  if exists (select 1 from public.team) then return public.is_member(); end if;
  insert into public.team (email, name, role) values (e, null, 'admin');
  return true;
end;
$$;

-- Everyday records: every team member can read, add and edit; only admins can delete.
do $$
declare t text;
begin
  foreach t in array array['vehicles','jobs','fuel','fines','documents','expenses','tyres','tyre_events','repairs','odometer'] loop
    continue when to_regclass('public.' || t) is null;
    execute format('drop policy if exists members_all on public.%I', t);
    execute format('drop policy if exists members_read on public.%I', t);
    execute format('drop policy if exists members_insert on public.%I', t);
    execute format('drop policy if exists members_update on public.%I', t);
    execute format('drop policy if exists admins_delete on public.%I', t);
    execute format('create policy members_read on public.%I for select to authenticated using (public.is_member())', t);
    execute format('create policy members_insert on public.%I for insert to authenticated with check (public.is_member())', t);
    execute format('create policy members_update on public.%I for update to authenticated using (public.is_member()) with check (public.is_member())', t);
    execute format('create policy admins_delete on public.%I for delete to authenticated using (public.is_admin())', t);
  end loop;
end $$;

-- Setup: team list, reminder settings and route targets. Everyone reads; only admins change.
do $$
declare t text;
begin
  foreach t in array array['team','settings','depot_targets'] loop
    continue when to_regclass('public.' || t) is null;
    execute format('drop policy if exists members_all on public.%I', t);
    execute format('drop policy if exists members_read on public.%I', t);
    execute format('drop policy if exists admins_write on public.%I', t);
    execute format('create policy members_read on public.%I for select to authenticated using (public.is_member())', t);
    execute format('create policy admins_write on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t);
  end loop;
end $$;

-- ---------- Change log ----------
create table if not exists public.change_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_email text,
  table_name text not null,
  row_id text,
  plate text,
  action text not null,          -- insert / update / delete
  changes jsonb not null default '{}'   -- insert/delete: the record; update: {field: [old, new]}
);
create index if not exists change_log_at_idx on public.change_log (at desc);
create index if not exists change_log_row_idx on public.change_log (table_name, row_id);

grant select on public.change_log to authenticated;
revoke all on public.change_log from anon;
alter table public.change_log enable row level security;
drop policy if exists members_read on public.change_log;
create policy members_read on public.change_log for select to authenticated using (public.is_member());
-- No insert/update/delete policies: only the trigger below writes, and nobody can edit or erase the log from the app.

create or replace function public.log_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  r jsonb := coalesce(n, o);
  ch jsonb;
begin
  if tg_op = 'UPDATE' then
    select jsonb_object_agg(k.key, jsonb_build_array(o -> k.key, k.value)) into ch
      from jsonb_each(n) k
     where k.key <> 'updated_at' and (o -> k.key) is distinct from k.value;
    if ch is null then return new; end if;
  else
    ch := r - 'updated_at';
  end if;
  insert into public.change_log (user_email, table_name, row_id, plate, action, changes)
  values (coalesce(auth.jwt() ->> 'email', 'system'), tg_table_name,
          coalesce(r ->> 'id', r ->> 'email', r ->> 'depot_group'), r ->> 'plate', lower(tg_op), ch);
  return coalesce(new, old);
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['vehicles','jobs','fuel','fines','documents','expenses','tyres','tyre_events','repairs','odometer','team','settings','depot_targets'] loop
    continue when to_regclass('public.' || t) is null;
    execute format('drop trigger if exists log_%I on public.%I', t, t);
    execute format('create trigger log_%I after insert or update or delete on public.%I for each row execute function public.log_change()', t, t);
  end loop;
end $$;

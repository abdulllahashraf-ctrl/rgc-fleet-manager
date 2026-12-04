-- Access rule tests. Any failure raises an exception and stops the run.
insert into vehicles (id, plate, type, status) values ('t1', '30001', 'Truck', 'Active'), ('t2', '30002', 'Truck', 'Active');
insert into jobs (plate, date, cost, status) values ('30001', current_date, 100, 'Open');

set role authenticated;
set request.jwt.claims = '{"email":"first@test.local"}';
do $$ begin assert public.claim_first_admin(), 'first sign-in should become a member'; end $$;
do $$ begin assert public.is_admin(), 'first person should be admin'; end $$;
insert into team (email, role) values ('coord@test.local', 'coordinator');

set request.jwt.claims = '{"email":"outsider@test.local"}';
do $$ begin assert not public.claim_first_admin(), 'outsider must not get in'; end $$;
do $$ begin assert (select count(*) from vehicles) = 0, 'outsider must not see vehicles'; end $$;

set request.jwt.claims = '{"email":"coord@test.local"}';
do $$ begin assert (select count(*) from vehicles) = 2, 'coordinator should see vehicles'; end $$;
do $$ begin
  begin update vehicles set driver = 'D1' where plate = '30001'; raise exception 'coordinator changed vehicle master details';
  exception when insufficient_privilege then null; end;
end $$;
update vehicles set status = 'In workshop', odo = 1000 where plate = '30001';
-- the app saves with upsert: an existing vehicle's odometer / status must go through, other fields must not
insert into vehicles (id, plate, odo) values ((select id from vehicles where plate = '30001'), '30001', 1500)
  on conflict (id) do update set odo = excluded.odo;
do $$ begin assert (select odo from vehicles where plate = '30001') = 1500, 'coordinator upsert of odometer failed'; end $$;
do $$ begin
  begin insert into vehicles (id, plate, depot) values ((select id from vehicles where plate = '30001'), '30001', 'Elsewhere')
    on conflict (id) do update set depot = excluded.depot; raise exception 'coordinator changed depot via upsert';
  exception when insufficient_privilege then null; end;
end $$;
do $$ begin assert (select status from vehicles where plate = '30001') = 'In workshop', 'coordinator could not change status'; end $$;
do $$ begin
  begin insert into vehicles (id, plate) values ('c1', '39999'); raise exception 'coordinator added a vehicle';
  exception when insufficient_privilege then null; end;
end $$;
do $$ begin
  begin insert into master_items (kind, name) values ('depot', 'X'); raise exception 'coordinator added a master item';
  exception when insufficient_privilege then null; end;
end $$;
do $$ begin
  begin insert into documents (plate, doc_type, expiry) values ('30001', 'Other', current_date); raise exception 'permit type outside masters accepted';
  exception when check_violation then null; end;
end $$;
insert into documents (plate, doc_type, expiry) values ('30001', 'RTA permit', current_date);
do $$ begin
  begin insert into expenses (plate, date, category, amount) values ('30001', current_date, 'Other', 5); raise exception 'expense category outside masters accepted';
  exception when check_violation then null; end;
end $$;
insert into expenses (plate, date, category, sub_category, amount) values ('30001', current_date, 'Battery', null, 5), ('30001', current_date, 'Permit', 'RTA permit', 5);
delete from jobs;
do $$ begin assert (select count(*) from jobs) = 1, 'coordinator must not be able to delete'; end $$;
do $$ begin
  begin insert into team (email) values ('x@test.local'); raise exception 'coordinator added a team member';
  exception when insufficient_privilege then null; end;
end $$;
update settings set reminder_days = 5 where id = 1;
do $$ begin assert (select reminder_days from settings where id = 1) = 30, 'coordinator changed settings'; end $$;

set request.jwt.claims = '{"email":"first@test.local"}';
delete from jobs;
do $$ begin assert (select count(*) from jobs) = 0, 'admin delete failed'; end $$;

set role anon;
set request.jwt.claims = '{}';
do $$ begin
  begin perform count(*) from vehicles; raise exception 'anonymous visitor could read vehicles';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

do $$ begin
  assert exists (select 1 from change_log where table_name = 'vehicles' and user_email = 'coord@test.local' and action = 'update' and changes ? 'status'), 'coordinator edit not logged';
  assert exists (select 1 from change_log where table_name = 'jobs' and user_email = 'first@test.local' and action = 'delete'), 'admin delete not logged';
end $$;


-- ---------- Routes, route days, handovers ----------
reset role;
insert into vehicles (id, plate, type, status, depot) values ('t3', '30003', 'Truck', 'Active', 'Sharjah'), ('t4', '30004', 'Truck', 'Active', 'Abu Dhabi'), ('t5', '30005', 'Truck', 'Active', 'Abu Dhabi');
insert into team (email, role, depots) values ('shj@test.local', 'coordinator', array['Sharjah']) on conflict (email) do update set depots = excluded.depots;
set role authenticated;
set request.jwt.claims = '{"email":"shj@test.local"}';
do $$ begin
  begin insert into routes (route_no, depot) values ('X1', 'Sharjah'); raise exception 'coordinator added a route';
  exception when insufficient_privilege then null; end;
end $$;
set request.jwt.claims = '{"email":"first@test.local"}';
insert into routes (route_no, depot, max_vehicles) values ('101', 'Sharjah', 1), ('102', 'Sharjah', 1), ('201', 'Abu Dhabi', 2);
-- coordinator of Sharjah: can save Sharjah routes, not Abu Dhabi
set request.jwt.claims = '{"email":"shj@test.local"}';
do $$ begin assert public.set_route_day(current_date, '[{"route_no":"101","plate":"30001"},{"route_no":"102","plate":"30002"}]') = 2, 'day save failed'; end $$;
do $$ begin
  begin perform public.set_route_day(current_date, '[{"route_no":"201","plate":"30004"}]'); raise exception 'coordinator saved another depot''s route';
  exception when insufficient_privilege then null; end;
end $$;
-- same vehicle on two routes the same day
do $$ begin
  begin perform public.set_route_day(current_date, '[{"route_no":"101","plate":"30003"},{"route_no":"102","plate":"30003"}]'); raise exception 'duplicate in one save accepted';
  exception when unique_violation then null; end;
end $$;
-- swap between routes works in one save
do $$ begin perform public.set_route_day(current_date, '[{"route_no":"101","plate":"30002"},{"route_no":"102","plate":"30001"}]'); end $$;
do $$ begin assert (select plate from route_days where date = current_date and route_no = '101') = '30002', 'swap failed'; end $$;
-- a vehicle already on an Abu Dhabi route cannot go on a Sharjah route the same day
set request.jwt.claims = '{"email":"first@test.local"}';
do $$ begin perform public.set_route_day(current_date, '[{"route_no":"201","plate":"30004"},{"route_no":"201","plate":"30005"}]'); end $$;
do $$ begin assert (select count(*) from route_days where date = current_date and route_no = '201') = 2, 'two vehicles on the 2-vehicle route failed'; end $$;
set request.jwt.claims = '{"email":"shj@test.local"}';
do $$ begin
  begin perform public.set_route_day(current_date, '[{"route_no":"101","plate":"30004"}]'); raise exception 'vehicle on two depots'' routes accepted';
  exception when unique_violation then null; end;
end $$;
-- capacity: a 1-vehicle route cannot take 2 through direct inserts either
set request.jwt.claims = '{"email":"first@test.local"}';
do $$ begin
  begin insert into route_days (date, route_no, plate) values (current_date, '101', '30003'); raise exception 'route over capacity accepted';
  exception when unique_violation then null; end;
end $$;
-- coordinators cannot delete route days directly
set request.jwt.claims = '{"email":"shj@test.local"}';
delete from route_days;
do $$ begin assert (select count(*) from route_days) = 4, 'coordinator deleted route days'; end $$;
-- handovers: own depot only, no delete
insert into handovers (date, plate, depot, to_name) values (current_date, '30003', 'Sharjah', 'Driver A');
do $$ begin
  begin insert into handovers (date, plate, depot) values (current_date, '30004', 'Abu Dhabi'); raise exception 'handover for another depot accepted';
  exception when insufficient_privilege then null; end;
end $$;
set request.jwt.claims = '{"email":"first@test.local"}';
insert into handovers (date, plate, depot) values (current_date, '30004', 'Abu Dhabi');
set request.jwt.claims = '{"email":"shj@test.local"}';
do $$ begin assert (select count(*) from handovers) = 1, 'coordinator sees another depot''s handovers'; end $$;
delete from handovers;
do $$ begin assert (select count(*) from handovers) = 1, 'coordinator deleted a handover'; end $$;
reset role;

-- rename a master item updates the records that use it (admin)
set role authenticated;
set request.jwt.claims = '{"email":"first@test.local"}';
do $$ begin perform public.rename_master((select id from master_items where kind = 'permit_type' and name = 'RTA permit'), 'RTA trade permit'); end $$;
do $$ begin assert (select count(*) from documents where doc_type = 'RTA trade permit') = 1 and (select count(*) from expenses where sub_category = 'RTA trade permit') = 1, 'rename did not cascade'; end $$;
set request.jwt.claims = '{"email":"coord@test.local"}';
do $$ begin
  begin perform public.rename_master((select id from master_items where kind = 'depot' and name = 'DIP'), 'X'); raise exception 'coordinator renamed a master';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- vehicles can never be deleted through the API, not even by an admin
set role authenticated;
set request.jwt.claims = '{"email":"first@test.local"}';
do $$ begin
  begin delete from vehicles where plate = '30001'; raise exception 'admin deleted a vehicle';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin assert exists (select 1 from vehicles where plate = '30001'), 'admin deleted a vehicle'; end $$;

-- photo storage membership check works from the user id alone (no email claim)
insert into auth.users (id, email) values ('00000000-0000-0000-0000-000000000001', 'First@test.local') on conflict do nothing;
set role authenticated;
set request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}';
do $$ begin assert public.is_member_uid(), 'member not recognised by user id'; end $$;
set request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000009","role":"authenticated"}';
do $$ begin assert not public.is_member_uid(), 'stranger recognised as member'; end $$;
reset role;

select 'All database rule tests passed.' as result;

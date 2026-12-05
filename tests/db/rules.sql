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
-- earlier tests left 30001/30002 in the workshop; routes need vehicles on the road
update repairs set out_at = coalesce(out_at, in_at) where plate in ('30001', '30002');
update vehicles set status = 'Active' where plate in ('30001', '30002');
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
-- a coordinator cannot put another depot's vehicle on their route (admin must move the vehicle first)
set request.jwt.claims = '{"email":"first@test.local"}';
insert into vehicles (id, plate, type, status, depot) values ('t6', '30006', 'Truck', 'Active', 'Abu Dhabi');
set request.jwt.claims = '{"email":"shj@test.local"}';
do $$ begin
  begin perform public.set_route_day(current_date, '[{"route_no":"101","plate":"30006"}]'); raise exception 'another depot''s vehicle accepted on a coordinator route';
  exception when insufficient_privilege then null; end;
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
insert into handovers (date, plate, depot, to_name, change_reason) values (current_date, '30003', 'Sharjah', 'Driver A', 'Annual leave');
do $$ begin
  begin insert into handovers (date, plate, depot, change_reason) values (current_date, '30004', 'Abu Dhabi', 'Annual leave'); raise exception 'handover for another depot accepted';
  exception when insufficient_privilege then null; end;
end $$;
set request.jwt.claims = '{"email":"first@test.local"}';
do $$ begin
  begin insert into handovers (date, plate, depot, change_reason) values (current_date, '30004', 'Abu Dhabi', 'Annual leave'); raise exception 'admin created a handover';
  exception when insufficient_privilege then null; end;
end $$;
reset role; set request.jwt.claims = '{}';
insert into handovers (date, plate, depot, change_reason) values (current_date, '30004', 'Abu Dhabi', 'Annual leave');
set role authenticated;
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

-- ---------- handover approval and automatic monthly odometer ----------
reset role;
set request.jwt.claims = '{}';
insert into vehicles (id, plate, depot, odo) values ('k1', '40001', 'Sharjah', 100000) on conflict do nothing;
insert into odometer (plate, month, start_km, end_km) values ('40001', to_char(current_date - interval '1 month', 'YYYY-MM'), 99000, 100000);
set role authenticated;
set request.jwt.claims = '{"email":"shj@test.local"}';
-- a coordinator's handover is pending, even if they try to approve it; vehicle not touched yet
insert into handovers (id, date, plate, depot, odo, to_name, status, change_reason) values ('hk1', current_date, '40001', 'Sharjah', 100800, 'New Driver', 'Approved', 'Annual leave');
do $$ begin assert (select status from handovers where id = 'hk1') = 'Pending approval', 'coordinator approved own handover'; end $$;
do $$ begin assert (select odo from vehicles where plate = '40001') = 100000, 'pending handover changed the odometer'; end $$;
-- workshop entry by the coordinator updates the month's reading right away
insert into repairs (id, plate, in_at, odo) values ('rk1', '40001', now(), 100500);
do $$ begin assert (select odo from vehicles where plate = '40001') = 100500, 'repair odometer not recorded'; end $$;
do $$ begin assert (select start_km || '/' || end_km from odometer where plate = '40001' and month = to_char(current_date, 'YYYY-MM')) = '100000/100500', 'month not started from last month end'; end $$;
-- admin approves: driver and odometer updated, month end moves up
set request.jwt.claims = '{"email":"first@test.local"}';
do $$ begin
  begin update handovers set to_name = 'Someone else' where id = 'hk1'; raise exception 'admin edited a handover';
  exception when insufficient_privilege then null; end;
end $$;
update handovers set status = 'Approved' where id = 'hk1';
do $$ begin assert (select driver || '/' || odo from vehicles where plate = '40001') = 'New Driver/100800', 'approval did not update vehicle'; end $$;
do $$ begin assert (select end_km from odometer where plate = '40001' and month = to_char(current_date, 'YYYY-MM')) = 100800, 'approval did not update month'; end $$;
do $$ begin assert (select approved_by from handovers where id = 'hk1') = 'first@test.local', 'approver not recorded'; end $$;
-- a typo (far too high) is ignored; a lower reading never lowers the month end
insert into fuel (id, plate, date, amount, odo) values ('fk1', '40001', current_date, 50, 4569784), ('fk2', '40001', current_date, 50, 100600);
do $$ begin assert (select end_km from odometer where plate = '40001' and month = to_char(current_date, 'YYYY-MM')) = 100800 and (select odo from vehicles where plate = '40001') = 100800, 'typo or lower reading changed odometer'; end $$;
-- coordinator cannot change an approved handover
set request.jwt.claims = '{"email":"shj@test.local"}';
do $$ begin
  begin update handovers set remarks = 'x' where id = 'hk1'; raise exception 'coordinator changed approved handover';
  exception when insufficient_privilege then null; end;
end $$;
-- return flow: admin returns with a reason, coordinator corrects and resends, admin cannot re-approve an approved one
insert into handovers (id, date, plate, depot, odo, to_name, change_reason) values ('hk2', current_date, '40001', 'Sharjah', 101500, 'Driver Two', 'Annual leave');
set request.jwt.claims = '{"email":"first@test.local"}';
do $$ begin
  begin update handovers set status = 'Returned' where id = 'hk2'; raise exception 'returned without a reason';
  exception when check_violation then null; end;
end $$;
update handovers set status = 'Returned', return_note = 'Odometer photo missing' where id = 'hk2';
do $$ begin assert (select status from handovers where id = 'hk2') = 'Returned', 'return not saved';
  assert (select driver from vehicles where plate = '40001') = 'New Driver', 'returned handover changed the driver'; end $$;
do $$ begin
  begin update handovers set status = 'Approved' where id = 'hk2'; raise exception 'admin approved a returned handover before it was resent';
  exception when insufficient_privilege then null; end;
end $$;
set request.jwt.claims = '{"email":"shj@test.local"}';
update handovers set odo = 101600, return_note = null where id = 'hk2';
do $$ begin assert (select status from handovers where id = 'hk2') = 'Pending approval', 'resent handover not pending';
  assert (select return_note from handovers where id = 'hk2') = 'Odometer photo missing', 'coordinator cleared the return reason'; end $$;
set request.jwt.claims = '{"email":"first@test.local"}';
update handovers set status = 'Approved' where id = 'hk2';
do $$ begin assert (select driver from vehicles where plate = '40001') = 'Driver Two', 'resent handover approval did not apply';
  assert (select odo from vehicles where plate = '40001') >= 101600, 'resent handover odometer not applied'; end $$;
-- admin deletes approved/returned handovers only; a pending one stays; the vehicle keeps what the approval set
reset role; set request.jwt.claims = '{}';
insert into handovers (id, date, plate, depot, to_name, status, change_reason) values ('hk3', current_date, '40001', 'Sharjah', 'X', 'Pending approval', 'Annual leave');
set role authenticated; set request.jwt.claims = '{"email":"first@test.local"}';
delete from handovers where id in ('hk2', 'hk3');
do $$ begin assert not exists (select 1 from handovers where id = 'hk2'), 'admin could not delete an approved handover';
  assert exists (select 1 from handovers where id = 'hk3'), 'admin deleted a pending handover';
  assert (select driver from vehicles where plate = '40001') = 'Driver Two', 'delete changed the vehicle'; end $$;
-- ---------- lease vehicles: temporary replacement, expense lock, return, permanent replacement ----------
set request.jwt.claims = '{"email":"first@test.local"}';
insert into vehicles (id, plate, type, status, depot, company) values ('l1', '50001', 'Truck', 'Active', 'Sharjah', 'DOLLAR'), ('l2', '50002', 'Truck', 'Active', 'Sharjah', 'RWI');
set request.jwt.claims = '{"email":"shj@test.local"}';
insert into handovers (id, date, plate, depot, kind, reason, workshop, temp_plate, temp_make, odo) values ('lh1', current_date - 10, '50001', 'Sharjah', 'Send for repair', 'Service', null, 'tmp 900', 'Isuzu', 120000);
do $$ begin assert not exists (select 1 from vehicles where plate = 'TMP 900'), 'temporary vehicle added before approval';
  assert not exists (select 1 from vehicle_swaps), 'swap before approval'; end $$;
do $$ begin
  begin insert into handovers (id, date, plate, depot, kind, reason, temp_plate) values ('lh9', current_date, '50002', 'Sharjah', 'Send for repair', 'Service', 'T2'); raise exception 'temporary vehicle for an owned vehicle accepted';
  exception when raise_exception then if sqlerrm like '%temporary vehicle for an owned%' then raise; end if; end;
end $$;
set request.jwt.claims = '{"email":"first@test.local"}';
update handovers set status = 'Approved' where id = 'lh1';
do $$ begin
  assert (select status from vehicles where plate = 'TMP 900') = 'Temporary', 'temporary vehicle not added on approval';
  assert (select depot from vehicles where plate = 'TMP 900') = 'Sharjah', 'temporary vehicle depot';
  assert (select status from vehicles where plate = '50001') = 'In workshop', 'lease vehicle not in workshop';
  assert exists (select 1 from repairs where plate = '50001' and out_at is null and workshop = 'Dollar'), 'workshop entry not opened at the lessor';
  assert exists (select 1 from vehicle_swaps where original_plate = '50001' and temp_plate = 'TMP 900' and to_date is null), 'swap not recorded'; end $$;
-- expense lock
insert into fuel (plate, date, amount) values ('TMP 900', current_date - 5, 100);
insert into fuel (plate, date, amount) values ('50001', current_date - 10, 100);
do $$ begin
  begin insert into fuel (plate, date, amount) values ('50001', current_date - 5, 100); raise exception 'fuel booked on the original while away';
  exception when raise_exception then if sqlerrm not like '%Book this fuel on TMP 900%' then raise; end if; end;
end $$;
-- other expenses (month-end entries) can still go on the original while it is away
insert into expenses (plate, date, category, amount) values ('50001', current_date - 5, 'Vehicle Passing', 200), ('50001', current_date - 5, 'Vehicle Renewal', 40);
-- return
set request.jwt.claims = '{"email":"shj@test.local"}';
do $$ begin
  begin insert into handovers (id, date, plate, depot, kind, odo) values ('lh7', current_date - 2, '50001', 'Sharjah', 'Return from repair', 120400); raise exception 'return without the person taking it over accepted';
  exception when raise_exception then if sqlerrm like '%return without%' then raise; end if; end;
end $$;
-- the leasing company swaps the temporary vehicle
insert into handovers (id, date, plate, depot, kind, temp_plate) values ('lh6', current_date - 4, '50001', 'Sharjah', 'Temporary vehicle change', 'TMP 901');
set request.jwt.claims = '{"email":"first@test.local"}';
update handovers set status = 'Approved' where id = 'lh6';
do $$ begin assert (select status from vehicles where plate = 'TMP 900') = 'Returned', 'old temporary vehicle not returned on change';
  assert (select status from vehicles where plate = 'TMP 901') = 'Temporary', 'new temporary vehicle not added';
  assert (select count(*) from vehicle_swaps where original_plate = '50001' and to_date is null) = 1, 'more than one open swap'; end $$;
-- a vehicle under repair cannot go on a route
insert into routes (route_no, depot, active, max_vehicles) values ('L1R', 'Sharjah', true, 1) on conflict do nothing;
set request.jwt.claims = '{"email":"shj@test.local"}';
do $$ begin
  begin perform public.set_route_day(current_date - 3, '[{"route_no":"L1R","plate":"50001"}]'); raise exception 'vehicle under repair put on a route';
  exception when check_violation then if sqlerrm not like '%under repair%' then raise; end if; end;
end $$;
set request.jwt.claims = '{"email":"shj@test.local"}';
insert into handovers (id, date, plate, depot, kind, odo, to_name) values ('lh2', current_date - 2, '50001', 'Sharjah', 'Return from repair', 120400, 'Driver Back');
set request.jwt.claims = '{"email":"first@test.local"}';
update handovers set status = 'Approved' where id = 'lh2';
do $$ begin
  assert (select status from vehicles where plate = 'TMP 901') = 'Returned', 'temporary vehicle not returned';
  assert (select driver from vehicles where plate = '50001') = 'Driver Back', 'returned vehicle not handed over';
  assert (select status from vehicles where plate = '50001') = 'Active', 'original not active after return';
  assert not exists (select 1 from repairs where plate = '50001' and out_at is null), 'workshop entry not closed';
  assert (select to_date from vehicle_swaps where temp_plate = 'TMP 901') = current_date - 2, 'swap not closed'; end $$;
-- back and handed over: it can run a route again from the return day
set request.jwt.claims = '{"email":"shj@test.local"}';
select public.set_route_day(current_date - 2, '[{"route_no":"L1R","plate":"50001"}]');
set request.jwt.claims = '{"email":"first@test.local"}';
do $$ begin
  begin insert into fuel (plate, date, amount) values ('ZZ 404', current_date, 10); raise exception 'fuel on a vehicle not in the list accepted';
  exception when raise_exception then if sqlerrm not like '%not in the vehicle list%' then raise; end if; end;
end $$;
insert into fuel (plate, date, amount) values ('50001', current_date - 1, 100), ('TMP 901', current_date - 2, 50);
do $$ begin
  begin insert into fuel (plate, date, amount) values ('TMP 901', current_date - 1, 100); raise exception 'fuel booked on a returned temporary vehicle';
  exception when raise_exception then if sqlerrm not like '%was not in use%' then raise; end if; end;
end $$;
-- permanent replacement keeps the count
set request.jwt.claims = '{"email":"shj@test.local"}';
do $$ begin
  begin insert into handovers (id, date, plate, depot, kind, new_plate) values ('lh8', current_date, '50002', 'Sharjah', 'Permanent replacement', 'N2'); raise exception 'permanent replacement of an owned vehicle accepted';
  exception when raise_exception then if sqlerrm like '%permanent replacement of an owned%' then raise; end if; end;
end $$;
insert into handovers (id, date, plate, depot, kind, new_plate, new_make, new_odo) values ('lh3', current_date, '50001', 'Sharjah', 'Permanent replacement', '50099', 'Mitsubishi', 10);
set request.jwt.claims = '{"email":"first@test.local"}';
update handovers set status = 'Approved' where id = 'lh3';
do $$ begin
  assert (select status from vehicles where plate = '50001') = 'Replaced', 'old vehicle not replaced';
  assert (select replaced_by from vehicles where plate = '50001') = '50099', 'replaced_by not set';
  assert (select status || '/' || depot || '/' || company || '/' || replaces from vehicles where plate = '50099') = 'Active/Sharjah/DOLLAR/50001', 'new vehicle not set up'; end $$;
-- ---------- User / vehicle change needs a reason from Masters; masters renames reach handovers ----------
set request.jwt.claims = '{"email":"shj@test.local"}';
do $$ begin
  begin insert into handovers (id, date, plate, depot, kind, to_name) values ('cr1', current_date, '50002', 'Sharjah', 'User / vehicle change', 'X'); raise exception 'user change without a reason accepted';
  exception when raise_exception then if sqlerrm like '%without a reason%' then raise; end if; end;
  begin insert into handovers (id, date, plate, depot, kind, to_name, change_reason) values ('cr2', current_date, '50002', 'Sharjah', 'User / vehicle change', 'X', 'Holiday'); raise exception 'reason outside masters accepted';
  exception when check_violation then null; end;
end $$;
insert into handovers (id, date, plate, depot, kind, to_name, change_reason) values ('cr3', current_date, '50002', 'Sharjah', 'User / vehicle change', 'X', 'Annual leave');
set request.jwt.claims = '{"email":"first@test.local"}';
update handovers set status = 'Approved' where id = 'cr3';
select public.rename_master((select id from master_items where kind = 'change_reason' and name = 'Annual leave'), 'Annual vacation');
do $$ begin assert (select change_reason from handovers where id = 'cr3') = 'Annual vacation', 'rename did not reach the approved handover'; end $$;
select public.rename_master((select id from master_items where kind = 'depot' and name = 'Sharjah'), 'Sharjah Depot');
do $$ begin assert (select depot from handovers where id = 'cr3') = 'Sharjah Depot', 'depot rename refused or missed handovers'; end $$;
-- ---------- approved handovers update the route sheet ----------
set request.jwt.claims = '{"email":"first@test.local"}';
insert into vehicles (id, plate, type, status, depot, company) values ('r1', '60001', 'Truck', 'Active', 'Sharjah Depot', 'RWI'), ('r2', '60002', 'Truck', 'Active', 'Sharjah Depot', 'RWI'), ('r3', '60003', 'Car', 'Active', 'Sharjah Depot', 'DOLLAR');
insert into routes (route_no, depot, active, max_vehicles) values ('R60', 'Sharjah Depot', true, 1), ('R61', 'Sharjah Depot', true, 1);
update team set depots = array['Sharjah Depot'] where email = 'shj@test.local';
-- user change with a route: 60001 runs R60 from today and becomes its regular vehicle
set request.jwt.claims = '{"email":"shj@test.local"}';
insert into handovers (id, date, plate, depot, kind, change_reason, to_name, route_no) values ('rh1', current_date, '60001', 'Sharjah Depot', 'User / vehicle change', 'Annual vacation', 'D1', 'R60');
set request.jwt.claims = '{"email":"first@test.local"}';
update handovers set status = 'Approved' where id = 'rh1';
do $$ begin assert exists (select 1 from route_days where route_no = 'R60' and plate = '60001' and date = current_date), 'route day not set on approval';
  assert (select default_plate from routes where route_no = 'R60') = '60001', 'regular vehicle not set'; end $$;
-- 60001 goes to the workshop: off the route; 60002 takes the route with a vehicle change
set request.jwt.claims = '{"email":"shj@test.local"}';
insert into handovers (id, date, plate, depot, kind, reason, workshop) values ('rh2', current_date, '60001', 'Sharjah Depot', 'Send for repair', 'Service', 'G1');
set request.jwt.claims = '{"email":"first@test.local"}';
update handovers set status = 'Approved' where id = 'rh2';
do $$ begin assert not exists (select 1 from route_days where plate = '60001' and date >= current_date), 'vehicle under repair still on a route'; end $$;
set request.jwt.claims = '{"email":"shj@test.local"}';
insert into handovers (id, date, plate, depot, kind, change_reason, to_name, route_no) values ('rh3', current_date, '60002', 'Sharjah Depot', 'User / vehicle change', 'Vehicle under repair', 'D2', 'R60');
set request.jwt.claims = '{"email":"first@test.local"}';
update handovers set status = 'Approved' where id = 'rh3';
do $$ begin assert (select plate from route_days where route_no = 'R60' and date = current_date) = '60002', 'replacement vehicle not on the route'; end $$;
-- back from the workshop onto R61
set request.jwt.claims = '{"email":"shj@test.local"}';
insert into handovers (id, date, plate, depot, kind, to_name, route_no) values ('rh4', current_date, '60001', 'Sharjah Depot', 'Return from repair', 'D1', 'R61');
set request.jwt.claims = '{"email":"first@test.local"}';
update handovers set status = 'Approved' where id = 'rh4';
do $$ begin assert exists (select 1 from route_days where route_no = 'R61' and plate = '60001' and date = current_date), 'returned vehicle not back on its route'; end $$;
-- lease car with a temporary vehicle: the temporary vehicle takes its route, and gives it back on return
set request.jwt.claims = '{"email":"shj@test.local"}';
insert into handovers (id, date, plate, depot, kind, change_reason, to_name, route_no) values ('rh5', current_date - 3, '60003', 'Sharjah Depot', 'User / vehicle change', 'Annual vacation', 'D3', 'R61');
set request.jwt.claims = '{"email":"first@test.local"}';
update handovers set status = 'Approved' where id = 'rh5';
set request.jwt.claims = '{"email":"shj@test.local"}';
insert into handovers (id, date, plate, depot, kind, reason, temp_plate) values ('rh6', current_date - 2, '60003', 'Sharjah Depot', 'Send for repair', 'Service', 'TT 1');
set request.jwt.claims = '{"email":"first@test.local"}';
update handovers set status = 'Approved' where id = 'rh6';
do $$ begin assert exists (select 1 from route_days where route_no = 'R61' and plate = 'TT 1' and date = current_date - 2), 'temporary vehicle did not take the route';
  assert (select default_plate from routes where route_no = 'R61') = 'TT 1', 'temporary vehicle not the regular vehicle while away'; end $$;
set request.jwt.claims = '{"email":"shj@test.local"}';
insert into handovers (id, date, plate, depot, kind, to_name) values ('rh7', current_date - 1, '60003', 'Sharjah Depot', 'Return from repair', 'D3');
set request.jwt.claims = '{"email":"first@test.local"}';
update handovers set status = 'Approved' where id = 'rh7';
do $$ begin assert exists (select 1 from route_days where route_no = 'R61' and plate = '60003' and date = current_date - 1), 'original not back on its route after return';
  assert (select default_plate from routes where route_no = 'R61') = '60003', 'regular vehicle not restored';
  assert not exists (select 1 from route_days where plate = 'TT 1' and date >= current_date - 1), 'temporary vehicle still on the route'; end $$;
reset role;

select 'All database rule tests passed.' as result;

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
update vehicles set driver = 'D1' where plate = '30001';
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
  assert exists (select 1 from change_log where table_name = 'vehicles' and user_email = 'coord@test.local' and action = 'update' and changes ? 'driver'), 'coordinator edit not logged';
  assert exists (select 1 from change_log where table_name = 'jobs' and user_email = 'first@test.local' and action = 'delete'), 'admin delete not logged';
end $$;

-- workshop jobs: closing needs an invoice number
reset role;
do $$ begin
  begin
    insert into jobs (plate, date, cost, status) values ('30009', current_date, 50, 'Closed');
    raise exception 'closed job without invoice was accepted';
  exception when check_violation then null;
  end;
end $$;
insert into jobs (plate, date, cost, status, invoice_no, lines) values ('30009', current_date, 50, 'Closed', 'INV-9', '[{"cat":"Battery","amount":50}]');

select 'All database rule tests passed.' as result;

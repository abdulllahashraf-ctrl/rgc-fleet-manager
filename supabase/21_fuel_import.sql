-- Romana Fleet Department: fuel bills by payment (Lootah credit or petty cash), vendor and who paid.
-- Bills can be imported from the Lootah statement or the petty-cash sheet (Excel) on the Fuel page.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

alter table public.fuel add column if not exists vendor text;
alter table public.fuel add column if not exists paid_by text;
update public.fuel set mode = 'Lootah credit' where mode = 'Fuel card';
update public.fuel set vendor = 'Lootah' where vendor is null and mode = 'Lootah credit';
create index if not exists fuel_date_idx on public.fuel (date);

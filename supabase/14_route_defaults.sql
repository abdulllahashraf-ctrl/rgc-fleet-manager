-- Route availability: the regular (default) vehicle of each route, from the route code master.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.
alter table public.routes add column if not exists default_plate text;

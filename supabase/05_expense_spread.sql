-- RGC Fleet Manager: spread permit and renewal costs over the months they cover
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.
alter table public.expenses add column if not exists spread_months int;

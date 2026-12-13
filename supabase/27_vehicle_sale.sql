-- Romana Fleet Department: sale date and details for vehicles marked Sold (they move to Masters -> Sold vehicles).
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.
alter table public.vehicles add column if not exists sold_date date;
alter table public.vehicles add column if not exists sale_note text;

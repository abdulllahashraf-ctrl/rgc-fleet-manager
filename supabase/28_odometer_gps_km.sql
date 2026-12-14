-- Romana Fleet Department: km run from GPS for a month when the vehicle's odometer is not working.
-- Used for mileage and fuel cost per km only when start and end readings are missing.
alter table public.odometer add column if not exists gps_km numeric;

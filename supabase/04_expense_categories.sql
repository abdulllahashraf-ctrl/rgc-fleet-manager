-- RGC Fleet Manager: petty cash / card expenses with category and sub-category
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

alter table public.expenses add column if not exists payment_type text;
alter table public.expenses add column if not exists sub_category text;
alter table public.expenses add column if not exists vendor text;
alter table public.expenses add column if not exists odo numeric;
alter table public.expenses add column if not exists voucher_no text;

-- Earlier entries stored the payment method in paid_by; move it across.
update public.expenses
   set payment_type = case when paid_by = 'Petty cash' then 'Petty cash' else 'Company card' end,
       paid_by = null
 where payment_type is null and paid_by in ('Petty cash', 'Company card', 'Bank transfer', 'Credit (vendor)');

create index if not exists expenses_date_idx on public.expenses (date);

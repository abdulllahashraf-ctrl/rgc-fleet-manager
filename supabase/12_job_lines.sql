-- Workshop jobs: estimate no., invoice no./date and category cost lines.
-- A job's cost counts as an expense only once it is Closed, and it can only be
-- closed with an invoice number. Run once in the Supabase SQL editor.

alter table public.jobs add column if not exists estimate_no  text;
alter table public.jobs add column if not exists invoice_no   text;
alter table public.jobs add column if not exists invoice_date date;
-- [{"cat":"Battery","desc":"Battery replaced","amount":450}, ...]
alter table public.jobs add column if not exists lines jsonb;

-- Jobs closed before this rule keep working (NOT VALID skips existing rows);
-- every new or edited job must have an invoice number to be Closed.
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'jobs_closed_needs_invoice') then
    alter table public.jobs add constraint jobs_closed_needs_invoice
      check (status is distinct from 'Closed' or coalesce(btrim(invoice_no), '') <> '') not valid;
  end if;
end $$;

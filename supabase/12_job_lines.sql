-- Workshop jobs: estimate no., invoice no./date and category cost lines.
-- Status follows the paperwork: PR pending -> PO pending (PR created) -> PO open -> Closed (invoice entered).
-- A job counts as expense from its job date. Run once in the Supabase SQL editor; safe to re-run.

alter table public.jobs add column if not exists estimate_no  text;
alter table public.jobs add column if not exists invoice_no   text;
alter table public.jobs add column if not exists invoice_date date;
-- [{"cat":"Battery","desc":"Battery replaced","amount":450}, ...]
alter table public.jobs add column if not exists lines jsonb;

alter table public.jobs drop constraint if exists jobs_closed_needs_invoice;

update public.jobs set status = case
  when coalesce(btrim(invoice_no), '') <> '' then 'Closed'
  when coalesce(btrim(po), '') <> '' then 'PO open'
  when coalesce(btrim(pr), '') <> '' then 'PO pending'
  else 'PR pending' end
where status is distinct from case
  when coalesce(btrim(invoice_no), '') <> '' then 'Closed'
  when coalesce(btrim(po), '') <> '' then 'PO open'
  when coalesce(btrim(pr), '') <> '' then 'PO pending'
  else 'PR pending' end;

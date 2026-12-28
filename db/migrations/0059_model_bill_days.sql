-- 0059: what DeepInfra billed, day by day, for the app's Insights (ADR 0132, D-623). Never edit an
-- earlier migration; add a new one instead. A privileged change for Didi's review.
--
-- One row per provider and Toronto day, written by the daily check. DeepInfra gives a day's detail
-- for about a month, so this is also the only lasting copy. A day without use has an empty list, so
-- the app can tell it from a day that was not read. The latest days are read again, since a bill
-- can still grow after midnight.
create table factory.model_bill_days (
  provider text not null check (provider ~ '^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$'),
  day date not null,
  -- Per model: its name, dollars, requests and tokens.
  models jsonb not null check (jsonb_typeof(models) = 'array'),
  read_at timestamptz not null,
  primary key (provider, day)
);

alter table factory.model_bill_days enable row level security;
create policy runner_all on factory.model_bill_days for all to factory_runner
  using (true) with check (true);
create policy app_read on factory.model_bill_days for select to factory_app using (true);
grant select, insert, update on factory.model_bill_days to factory_runner;
grant select on factory.model_bill_days to factory_app;

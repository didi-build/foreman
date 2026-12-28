-- 0062: what DigitalOcean billed and how busy its servers are, for the app's Insights (ADR 0132,
-- D-648). Never edit an earlier migration; add a new one instead. A privileged change for Didi's
-- review.
--
-- The daily check writes both. `hosting_bills` has one row per provider and month; the running
-- month's is replaced each day. `server_use_days` has one row per server and Toronto day.
-- DigitalOcean forgets a server's numbers once the server is replaced, so this is the lasting copy.
create table factory.hosting_bills (
  provider text not null check (provider ~ '^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$'),
  -- As YYYY-MM.
  month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  -- Tax included.
  usd numeric(12, 2) not null check (usd >= 0),
  tax_usd numeric(12, 2) not null check (tax_usd >= 0 and tax_usd <= usd),
  -- What the amount covers: up to this moment, or the month's end.
  billed_through timestamptz not null,
  read_at timestamptz not null,
  primary key (provider, month)
);

create table factory.server_use_days (
  server text not null check (server ~ '^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$'),
  day date not null,
  -- Per step of a few hours: its start, the most memory in use and the idle share.
  steps jsonb not null check (jsonb_typeof(steps) = 'array'),
  read_at timestamptz not null,
  primary key (server, day)
);

alter table factory.hosting_bills enable row level security;
create policy runner_all on factory.hosting_bills for all to factory_runner
  using (true) with check (true);
create policy app_read on factory.hosting_bills for select to factory_app using (true);
grant select, insert, update on factory.hosting_bills to factory_runner;
grant select on factory.hosting_bills to factory_app;

alter table factory.server_use_days enable row level security;
create policy runner_all on factory.server_use_days for all to factory_runner
  using (true) with check (true);
create policy app_read on factory.server_use_days for select to factory_app using (true);
grant select, insert, update on factory.server_use_days to factory_runner;
grant select on factory.server_use_days to factory_app;

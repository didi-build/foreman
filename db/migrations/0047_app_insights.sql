-- 0047: the app's costs, daily reports and developer log (ADR 0126, slice 3b). Never edit an
-- earlier migration; add a new one instead. A privileged change for Didi's review.
--
-- One row per daily check, written by the runner when the check is made. Counts and one amount
-- only: the check itself quotes titles, questions and Didi's words, and none of that is stored.
create table factory.daily_checks (
  id uuid primary key,
  made_at timestamptz not null,
  moved_forward integer not null check (moved_forward >= 0),
  waiting_for_didi integer not null check (waiting_for_didi >= 0),
  spent_usd numeric not null check (spent_usd >= 0),
  scans integer not null check (scans >= 0),
  scans_failed integer not null check (scans_failed between 0 and scans),
  scan_findings integer not null check (scan_findings >= 0),
  scan_new_ideas integer not null check (scan_new_ideas >= 0)
);
create index daily_checks_made on factory.daily_checks (made_at desc);

create trigger append_only_row before update or delete on factory.daily_checks
  for each row execute function factory.forbid_change();
create trigger append_only_truncate before truncate on factory.daily_checks
  for each statement execute function factory.forbid_change();

alter table factory.daily_checks enable row level security;
create policy runner_all on factory.daily_checks for all to factory_runner
  using (true) with check (true);
create policy app_read on factory.daily_checks for select to factory_app using (true);
grant select, insert on factory.daily_checks to factory_runner;
grant select on factory.daily_checks to factory_app;

-- What the costs and the log read besides 0046's columns. No run's transcript, budget or tokens,
-- no move's reason, and no scan's summary, which carries titles and findings.
grant select (id, project_id, model, outcome, turns, minutes, cost_usd) on factory.runs to factory_app;
grant select (id) on factory.transitions to factory_app;

create policy app_read on factory.github_deliveries for select to factory_app using (true);
grant select (delivery_id, event_type, repository, received_at, outcome, reason)
  on factory.github_deliveries to factory_app;

create policy app_read on factory.scans for select to factory_app using (true);
grant select (id, project_id, commit_sha, outcome, recorded_at) on factory.scans to factory_app;

-- The app asks every few seconds for the newest of each, so each has an index in that order.
create index runs_latest on factory.runs ((coalesce(ended_at, started_at)) desc);
create index transitions_latest on factory.transitions (at desc);
create index github_deliveries_latest on factory.github_deliveries (received_at desc);
create index scans_latest on factory.scans (recorded_at desc);

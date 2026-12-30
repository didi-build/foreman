-- 0067: what needs a look in each project's repository, for the tiles on the app's Work page (ADR
-- 0140, D-662). Never edit an earlier migration; add a new one instead. A privileged change for
-- Didi's review.
--
-- The reconcile flow reads GitHub and replaces the project's one row. Only what is so now counts,
-- so nothing older is kept.
create table factory.project_health (
  project_id uuid primary key references factory.projects (id),
  -- Whether the newest commit on main passed its checks. Null while they run, or with none.
  main_passes boolean,
  -- Per open pull request: number, title, whether it is a version update, when it was opened, and
  -- whether its checks pass.
  pull_requests jsonb not null check (jsonb_typeof(pull_requests) = 'array'),
  -- Null when GitHub does not look for them in this repository.
  security_holes integer check (security_holes >= 0),
  code_findings integer check (code_findings >= 0),
  read_at timestamptz not null
);

alter table factory.project_health enable row level security;
create policy runner_all on factory.project_health for all to factory_runner
  using (true) with check (true);
create policy app_read on factory.project_health for select to factory_app using (true);
grant select, insert, update on factory.project_health to factory_runner;
grant select on factory.project_health to factory_app;

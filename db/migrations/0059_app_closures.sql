-- 0059: closing a plan and archiving a project in Foreman's app (ADR 0134, D-625). Never edit an
-- earlier migration; add a new one instead. A privileged change for Didi's review.
--
-- One table that the app's role adds to and never changes. The newest row about a plan or a project
-- counts, and `reopened` takes back the one before it. The runner only reads it: it starts nothing
-- for what is closed or archived, and no record of Foreman's own changes.

create table factory.app_closures (
  id bigint generated always as identity primary key,
  -- The idea, the item with no idea, or the thread that has no idea yet. A thread's idea has its id.
  work_id text,
  project_id uuid references factory.projects (id),
  mark text not null,
  -- Didi's words. Empty when there are none.
  reason text not null check (length(reason) <= 2000),
  at timestamptz not null,
  check (num_nonnulls(work_id, project_id) = 1),
  check (mark in ('reopened', 'wont_do', 'already_done', 'archived')),
  check (mark = 'reopened' or (mark = 'archived') = (project_id is not null))
);

create trigger append_only_row before update or delete on factory.app_closures
  for each row execute function factory.forbid_change();
create trigger append_only_truncate before truncate on factory.app_closures
  for each statement execute function factory.forbid_change();
alter table factory.app_closures enable row level security;
create policy runner_read on factory.app_closures for select to factory_runner using (true);
create policy app_all on factory.app_closures for all to factory_app using (true) with check (true);
grant select on factory.app_closures to factory_runner;
grant select, insert on factory.app_closures to factory_app;

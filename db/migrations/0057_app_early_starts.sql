-- 0057: Didi's "Start it anyway" on a build that waits for other plans (ADR 0133, D-621). Never edit
-- an earlier migration; add a new one instead. A privileged change for Didi's review.
--
-- One table that the app's role adds to and never changes. The runner reads it and does the rest, so
-- the role still gets no right on Foreman's own records.

create table factory.chat_early_starts (
  -- Only a plan that Didi already approved with "Build it" can start early.
  chat_id text primary key references factory.chat_builds (chat_id),
  at timestamptz not null
);

create trigger append_only_row before update or delete on factory.chat_early_starts
  for each row execute function factory.forbid_change();
create trigger append_only_truncate before truncate on factory.chat_early_starts
  for each statement execute function factory.forbid_change();
alter table factory.chat_early_starts enable row level security;
create policy runner_read on factory.chat_early_starts for select to factory_runner using (true);
create policy app_all on factory.chat_early_starts for all to factory_app
  using (true) with check (true);
grant select on factory.chat_early_starts to factory_runner;
grant select, insert on factory.chat_early_starts to factory_app;

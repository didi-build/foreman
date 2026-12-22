-- 0051: Didi's tap on "Build it" in Foreman's app (ADR 0129, D-597). Never edit an earlier migration;
-- add a new one instead. A privileged change for Didi's review.
--
-- One table that the app's role adds to and never changes. The tap is Didi's approval of one exact
-- plan. The runner reads it and does the rest, so the role still gets no right on Foreman's own
-- records.

create table factory.chat_builds (
  -- One build for each thread. Its idea gets the same id.
  chat_id text primary key references factory.chats (id) check (chat_id <> 'main'),
  plan_version integer not null,
  hash text not null check (hash ~ '^[0-9a-f]{64}$'),
  at timestamptz not null,
  foreign key (chat_id, plan_version) references factory.chat_plans (chat_id, version)
);

create trigger append_only_row before update or delete on factory.chat_builds
  for each row execute function factory.forbid_change();
create trigger append_only_truncate before truncate on factory.chat_builds
  for each statement execute function factory.forbid_change();
alter table factory.chat_builds enable row level security;
create policy runner_read on factory.chat_builds for select to factory_runner using (true);
create policy app_all on factory.chat_builds for all to factory_app using (true) with check (true);
grant select on factory.chat_builds to factory_runner;
grant select, insert on factory.chat_builds to factory_app;

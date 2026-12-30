-- 0066: Didi's tap on "Create project" in Foreman's app, and what the runner made of it (ADR 0139,
-- D-659, D-660). Never edit an earlier migration; add a new one instead. A privileged change for
-- Didi's review.
--
-- Two tables that are only added to. The app's role adds the taps, and the runner's role adds what
-- happened. Neither can write the other's, so the app still cannot create anything itself.

create table factory.project_taps (
  -- The message whose card Didi tapped. It never changes, so its id names exactly what Didi saw.
  message_id uuid not null references factory.chat_messages (id),
  -- 1 for "Create project", and one more for each "Try again".
  try integer not null check (try >= 1),
  at timestamptz not null,
  primary key (message_id, try)
);

create table factory.project_tap_events (
  seq bigint generated always as identity primary key,
  message_id uuid not null,
  try integer not null,
  kind text not null check (kind in
    ('started', 'storage', 'repository', 'recorded', 'set_up', 'address', 'site', 'stopped')),
  -- Why it stopped, as a fixed code.
  reason text check (reason ~ '^[a-z_]{1,60}$'),
  at timestamptz not null,
  check ((kind = 'stopped') = (reason is not null)),
  foreign key (message_id, try) references factory.project_taps (message_id, try)
);
create index project_tap_events_message on factory.project_tap_events (message_id, seq);

create trigger append_only_row before update or delete on factory.project_taps
  for each row execute function factory.forbid_change();
create trigger append_only_truncate before truncate on factory.project_taps
  for each statement execute function factory.forbid_change();
create trigger append_only_row before update or delete on factory.project_tap_events
  for each row execute function factory.forbid_change();
create trigger append_only_truncate before truncate on factory.project_tap_events
  for each statement execute function factory.forbid_change();

alter table factory.project_taps enable row level security;
create policy runner_read on factory.project_taps for select to factory_runner using (true);
create policy app_all on factory.project_taps for all to factory_app using (true) with check (true);
grant select on factory.project_taps to factory_runner;
grant select, insert on factory.project_taps to factory_app;

alter table factory.project_tap_events enable row level security;
create policy app_read on factory.project_tap_events for select to factory_app using (true);
create policy runner_all on factory.project_tap_events for all to factory_runner
  using (true) with check (true);
grant select on factory.project_tap_events to factory_app;
grant select, insert on factory.project_tap_events to factory_runner;

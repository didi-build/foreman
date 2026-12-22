-- 0046: the app's service (ADR 0126, D-580, D-582). Its narrow role, `factory_app`, and the table
-- of app sessions. Never edit an earlier migration; add a new one instead. A privileged change for
-- Didi's review.
--
-- The role reads named columns of the tables the app shows and writes only app_sessions. It cannot
-- move an item, answer a request, change a setting, or read an approval link, a run token, a
-- decision or evidence. Its login user is created at deploy time with a credential from the vault,
-- never here. Tolerates a concurrent creation, like 0001.
do $$
begin
  if not exists (select from pg_roles where rolname = 'factory_app') then
    create role factory_app nologin;
  end if;
exception when duplicate_object or unique_violation then null;
end
$$;
grant usage on schema factory to factory_app;

-- One row per sign-in. Only the token's SHA-256 hash is stored, as for run tokens, so a copy of
-- this table signs nobody in. It names no person: only Didi's Google account can start one.
create table factory.app_sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  signed_in_with text not null check (signed_in_with in ('google')),
  created_at timestamptz not null,
  last_used_at timestamptz not null,
  -- The latest it can end, however much it is used.
  expires_at timestamptz not null check (expires_at > created_at),
  ended_at timestamptz
);
alter table factory.app_sessions enable row level security;
create policy runner_all on factory.app_sessions for all to factory_runner
  using (true) with check (true);
create policy app_all on factory.app_sessions for all to factory_app
  using (true) with check (true);
grant select, insert on factory.app_sessions to factory_app;
grant update (last_used_at, ended_at) on factory.app_sessions to factory_app;

-- What the app shows. Column by column, so a later column is not readable until a migration says so.
create policy app_read on factory.projects for select to factory_app using (true);
grant select (id, slug, name, deploy_target, object_storage) on factory.projects to factory_app;

create policy app_read on factory.nodes for select to factory_app using (true);
grant select (id, project_id, type, track, state, title, created_at) on factory.nodes to factory_app;

create policy app_read on factory.edges for select to factory_app using (true);
grant select (from_node, to_node, type) on factory.edges to factory_app;

create policy app_read on factory.transitions for select to factory_app using (true);
grant select (node_id, from_state, to_state, mode, at) on factory.transitions to factory_app;

create policy app_read on factory.runs for select to factory_app using (true);
grant select (node_id, bot, started_at, ended_at) on factory.runs to factory_app;

-- Only Didi's open requests. The payload holds the question; approval_url is not granted.
create policy app_read on factory.gate_requests for select to factory_app
  using (owner = 'didi' and status = 'open');
grant select (id, project_id, node_id, kind, owner, status, payload, created_at)
  on factory.gate_requests to factory_app;

create policy app_read on factory.settings for select to factory_app
  using (key in ('kill_switch', 'dry_run', 'stall_phone_alert_after_minutes', 'failure_threshold',
                 'daily_spend_call_usd', 'trusted_docs_hosts', 'package_registries'));
grant select (key, value) on factory.settings to factory_app;

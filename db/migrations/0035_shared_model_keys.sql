-- 0035: the shared model keys, for a project with no key of its own (D-499, amending D-143). Never
-- edit an earlier migration; add a new one instead. A privileged change for Didi's review: one
-- setting, and nothing else. No new table, column, role, grant, policy, secret or gate kind.
--
-- Why. Each bot file names its provider's key by a path with the run's project in it,
-- `projects/{project}/models/<provider>` (D-143), and a run whose project has no key there failed
-- to start. Every project's keys were copies of the same two keys, so each new project needed Didi
-- at a laptop to copy them into its own paths first. Now a project with no key of its own uses
-- the shared keys: the same path with this setting's project in place of its own. A project that
-- gets a key of its own, for a spending limit of its own, uses that one.
--
-- The runner falls back only when Windmill reports the project's own key as missing (404); any
-- other failed read refuses the run, so a project's own key is never passed over
-- (flows/lib/tasks.ts, src/core/model-keys.ts). The keys stay where they are: in Windmill, read
-- with the runner's folder scope, and only ever in a run's egress proxy Secret. No key is copied
-- or moved, and the egress proxy already takes every path under `projects/`.
--
-- The value: `{"project": "<slug>"}`, a project slug in the project list's own form. The first
-- names `rehearsal`, whose keys at `f/foreman/projects/rehearsal/models/deepinfra` and
-- `.../anthropic` are the ones every project's copies came from (first-hosting runbook step 12).
-- A malformed value refuses every run that would read it, naming the setting, never the value;
-- removing the setting turns the fallback off.
--
-- A value already set (by Didi, by hand) is left as it is. The insert is logged in
-- factory.settings_log like any other.
insert into factory.settings (key, value, updated_by, updated_at)
  values ('shared_model_keys', '{"project": "rehearsal"}', 'migration', now())
  on conflict (key) do nothing;

-- 0037: the npm registry for form-trial's and foreman-app's agent runs (D-505, D-187). Never edit
-- an earlier migration; add a new one instead. A privileged change for Didi's review: one
-- setting's value, and nothing else. No new table, column, role, grant, policy, secret or gate
-- kind.
--
-- Why. A Developer or Designer run reaches only the package registries its project's lockfile
-- uses, listed by project slug in the setting `package_registries` (D-187, flows/lib/tasks.ts).
-- Only the rehearsal's entry was ever set, by hand, so form-trial's and foreman-app's runs reached
-- no registry: they could not install the project's packages and run its checks, and form-trial's
-- Designer could never format its files, so CI stayed red (found by the form-trial warm-up,
-- 2026-12-01). Both projects come from Launchpad, whose lockfile uses the npm registry only.
--
-- The value. Each project's entry is `["registry.npmjs.org"]`. An entry already set is left as it
-- is, and so is every other project's: the existing value wins wherever both name a project. With
-- no setting yet, the setting is created with these two entries. The change is logged in
-- factory.settings_log like any other.
insert into factory.settings (key, value, updated_by, updated_at)
  values (
    'package_registries',
    '{"form-trial": ["registry.npmjs.org"], "foreman-app": ["registry.npmjs.org"]}',
    'migration',
    now()
  )
  on conflict (key) do update
    set value = excluded.value || factory.settings.value,
        updated_by = 'migration',
        updated_at = now()
    where not (factory.settings.value ? 'form-trial' and factory.settings.value ? 'foreman-app');

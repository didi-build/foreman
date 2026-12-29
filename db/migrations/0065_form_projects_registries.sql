-- 0065: the npm registry for the agent runs of the two projects the New project form made before
-- it added the entry itself, ankr and r2-test (O-187, N-117, D-505, D-187). Never edit an earlier
-- migration; add a new one instead. One setting's value, and nothing else: no new table, column,
-- role, grant, policy, secret or gate kind.
--
-- Why. A run reaches only the registries its project's entry in `package_registries` names, and a
-- project with no entry gets none. Migration 0037 covered form-trial and foreman-app. From now on
-- the form adds the entry of each new project.
--
-- An entry already set is left as it is, and so is every other project's.
insert into factory.settings (key, value, updated_by, updated_at)
  values (
    'package_registries',
    '{"ankr": ["registry.npmjs.org"], "r2-test": ["registry.npmjs.org"]}',
    'migration',
    now()
  )
  on conflict (key) do update
    set value = excluded.value || factory.settings.value,
        updated_by = 'migration',
        updated_at = now()
    where not (factory.settings.value ? 'ankr' and factory.settings.value ? 'r2-test');

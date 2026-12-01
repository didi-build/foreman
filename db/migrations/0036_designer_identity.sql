-- 0036: the Designer's git identity, for the spec step's authorship guard (D-503). Never edit an
-- earlier migration; add a new one instead. A privileged change for Didi's review: one setting,
-- and nothing else. No new table, column, role, grant, policy, secret or gate kind.
--
-- Why. The move out of Writing spec is guarded by `spec_edited_by_designer_only`: every commit of
-- the pull request that changed the spec's files was made by the Designer (docs/guards.md). The
-- guard compares each commit's author, as the runner's spec record holds it, with this setting,
-- and refused every spec while the setting was missing. The runner now records the spec itself
-- (src/core/spec-record.ts), each commit with its git author's email as GitHub gives it.
--
-- The value: the git email the Designer's image commits with, `designer@foreman.invalid`
-- (src/agent-images/opencode/repo-checkout.ts sets `<role>@foreman.invalid`, never a real
-- address). The Developer's commits carry `developer@foreman.invalid`, so a spec edit by the
-- Developer fails the guard, as the contract means. It is a fixed, public label, not a secret and
-- not personal data.
--
-- A value already set (by Didi, by hand) is left as it is. The insert is logged in
-- factory.settings_log like any other.
insert into factory.settings (key, value, updated_by, updated_at)
  values ('designer_identity', '"designer@foreman.invalid"', 'migration', now())
  on conflict (key) do nothing;

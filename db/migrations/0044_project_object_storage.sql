-- 0044: whether each project has an R2 bucket (ADR 0122, D-563, O-186). Never edit an earlier
-- migration; add a new one instead. A privileged change for Didi's review: one column with a
-- default on factory.projects, and one more check on factory.project_secret_names, and nothing
-- else. No new table, role, grant, policy or setting: the runner already inserts and reads
-- projects (0001), and factory_api reads them as before. No personal data: a true or false.
--
-- `object_storage` is true for a project that asked for object storage on the New project form:
-- its staging deploys bind the R2 bucket `<slug>-staging` as `BUCKET`. Every project recorded
-- before this migration has no bucket, so the default fills false in for each existing row, and
-- their deploys send exactly what they sent before. Turning it on for an existing project is open
-- (N-131): no runner code updates a project row.
alter table factory.projects add column object_storage boolean not null default false;

-- `BUCKET` is a binding Foreman sets now, so no product secret may take the name (ADR 0122). The
-- form already refuses it (src/core/deploy-target.ts); this keeps the table's check in step with
-- the form's rule, as 0030 did for DB and ASSETS. `not valid` checks every new row and leaves the
-- append-only table's existing rows unread; the form has never been able to record BUCKET's
-- name under a check that refused it, and any such row would stay as the record of what was set.
alter table factory.project_secret_names
  add constraint project_secret_names_name_not_bucket check (name <> 'BUCKET') not valid;

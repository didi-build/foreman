-- Empty the old versions of Windmill's scripts (D-643). Every deploy adds a version of each script,
-- about 13 MB in all, and Windmill's free edition never removes one. It does what Windmill's own
-- "delete script" does: the row stays, marked deleted, without its content.
--
-- A version is kept while it is the current one, for 14 days after its creation, and while a job
-- that has not ended uses it. The code of every version is in git.
with trimmed as (
  update script s
  set content = '', lock = '', schema = null, deleted = true
  where s.archived
    and not s.deleted
    and s.created_at < now() - interval '14 days'
    and not exists (
      select from v2_job_queue q
      join v2_job j on j.id = q.id
      where j.workspace_id = s.workspace_id and j.runnable_id = s.hash
    )
  returning 1
)
select count(*) from trimmed;

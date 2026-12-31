-- 0070: The weekly model test also covers the chat, the Developer, Platform and the Designer
-- (ADR 0141, D-668). Never edit an earlier migration; add a new one instead. A privileged change for
-- Didi's review: it widens what app_use_model may change. No new table and no personal data.
--
-- It starts no test of the new jobs and costs nothing. The setting `model_eval` still names only the
-- first three, and what the new ones may cost each week is Didi's to approve in a later migration.

alter table factory.model_eval_results drop constraint model_eval_results_role_check;
alter table factory.model_eval_results add constraint model_eval_results_role_check
  check (role in ('qa', 'triage', 'council', 'chat', 'developer', 'platform', 'designer'));

-- Seven jobs name more models than three did.
alter table factory.model_eval_jobs drop constraint model_eval_jobs_plan_check;
alter table factory.model_eval_jobs add constraint model_eval_jobs_plan_check check (
  jsonb_typeof(plan) = 'array' and jsonb_array_length(plan) between 1 and 12
  and octet_length(plan::text) <= 16384
);

-- A job's choices stay the open models the weekly test tests for it, so each new job has none until
-- the setting names it.
create or replace function factory.app_model_choices()
returns table (job text, task_type text, provider text, model text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with settings as (
    select (select value from factory.settings where key = 'model_routing_policy') as policy,
           (select value from factory.settings where key = 'model_catalog') as catalog,
           (select value from factory.settings where key = 'model_providers_approved') as approved,
           (select value from factory.settings where key = 'model_output_token_needs') as needs,
           (select value from factory.settings where key = 'model_eval') as test
  )
  select jobs.job, jobs.task_type, tested ->> 'provider', tested ->> 'model'
  from settings s
  cross join (values ('qa', 'qa:review'), ('triage', 'triage'), ('council', 'council'),
      ('chat', 'chat'), ('developer', 'developer:code'), ('platform', 'developer:infra'),
      ('designer', 'designer')) as jobs (job, task_type)
  cross join lateral jsonb_array_elements(s.test -> 'weekly') as tested
  cross join lateral (select s.catalog -> 'models' -> (tested ->> 'model') as entry) known
  where tested -> 'roles' ? jobs.job
    and s.policy -> 'taskTypes' ? jobs.task_type
    and known.entry ->> 'provider' = tested ->> 'provider'
    and known.entry -> 'pricePerMTok' ? 'standard'
    and s.approved ? (tested ->> 'provider')
    and (s.approved -> (tested ->> 'provider') ->> 'covers' = 'all'
         or known.entry -> 'resold' = 'false')
    and coalesce((known.entry ->> 'maxOutputTokens')::numeric
                   >= (s.needs ->> jobs.task_type)::numeric,
                 jsonb_typeof(known.entry -> 'maxOutputTokens') = 'null')
    -- The review and the jobs it reviews stay apart, whichever of them changes.
    and not exists (
      select
      from jsonb_each(s.policy -> 'taskTypes') as other (task_type, route)
      cross join lateral jsonb_array_elements(other.route -> 'candidates') as used
      where case
              when jobs.job = 'qa'
                then other.task_type in ('developer:code', 'developer:infra', 'designer')
              when jobs.job in ('developer', 'platform', 'designer')
                then other.task_type = 'qa:review'
              else false
            end
        and case s.policy ->> 'qaIndependence'
              when 'model_id' then used ->> 'model' = tested ->> 'model'
              else s.catalog -> 'models' -> (used ->> 'model') ->> 'family'
                     = known.entry ->> 'family'
            end)
$$;

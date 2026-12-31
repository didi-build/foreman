-- 0069: Didi changes in the app which model reviews, plans or decides in the Council (ADR 0129,
-- ADR 0132, D-667). Never edit an earlier migration; add a new one instead. A privileged change for
-- Didi's review. No new table and no personal data.
--
-- The app's role still has no write right on the settings, and app_change_setting still refuses the
-- routes. It gets two functions: one lists the models a job may use, the other changes the job to one
-- of those. The Developer, the Designer and the chat cannot be changed here, because the weekly model
-- test has no cases for them.

-- A job's choices are the open models that the weekly test tests for it and that a run could start
-- on: the same hard rules as src/core/routing.ts (ADR 0114 section 5), which checks them again for
-- every run. QA's model also stays apart from the ones the builders use now (D-158).
create function factory.app_model_choices()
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
  cross join (values ('qa', 'qa:review'), ('triage', 'triage'), ('council', 'council'))
    as jobs (job, task_type)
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
    and (jobs.job <> 'qa' or not exists (
      select
      from jsonb_each(s.policy -> 'taskTypes') as builder (task_type, route)
      cross join lateral jsonb_array_elements(builder.route -> 'candidates') as used
      where builder.task_type in ('developer:code', 'developer:infra', 'designer')
        and case s.policy ->> 'qaIndependence'
              when 'model_id' then used ->> 'model' = tested ->> 'model'
              else s.catalog -> 'models' -> (used ->> 'model') ->> 'family'
                     = known.entry ->> 'family'
            end))
$$;
revoke all on function factory.app_model_choices() from public;
grant execute on function factory.app_model_choices() to factory_app;

-- Gives a job one of its choices, from its next run on. The service level stays, where the model has
-- it. Answers false for anything that is not a choice.
create function factory.app_use_model(p_job text, p_model text) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_policy jsonb;
  v_choice record;
  v_tier text;
begin
  -- One change at a time, so each starts from the one before.
  select value into v_policy from factory.settings where key = 'model_routing_policy' for update;
  select * into v_choice from factory.app_model_choices() c
    where c.job = p_job and c.model = p_model;
  if not found then
    return false;
  end if;
  if v_policy #>> array['taskTypes', v_choice.task_type, 'candidates', '0', 'model'] = p_model then
    return true;
  end if;
  v_tier := v_policy #>> array['taskTypes', v_choice.task_type, 'candidates', '0', 'tier'];
  if not exists (
    select from factory.settings
    where key = 'model_catalog' and value -> 'models' -> p_model -> 'tiers' ? v_tier
  ) then
    v_tier := 'standard';
  end if;
  v_policy := jsonb_set(v_policy, array['taskTypes', v_choice.task_type, 'candidates'],
    jsonb_build_array(jsonb_build_object(
      'provider', v_choice.provider, 'model', p_model, 'tier', v_tier)));
  -- Every run records the policy's version, so each change gets its own.
  v_policy := jsonb_set(v_policy, '{version}', to_jsonb(
    to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '+app'));
  -- The settings' own trigger logs it.
  update factory.settings set value = v_policy, updated_by = 'didi:app', updated_at = now()
    where key = 'model_routing_policy';
  return true;
end
$$;
revoke all on function factory.app_use_model(text, text) from public;
grant execute on function factory.app_use_model(text, text) to factory_app;

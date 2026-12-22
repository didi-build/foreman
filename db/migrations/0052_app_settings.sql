-- 0052: the settings Didi changes in Foreman's app, and pausing one project (ADR 0129, D-601). Never
-- edit an earlier migration; add a new one instead. A privileged change for Didi's review.
--
-- The app's role still has no write right on the settings. It gets one function that changes five
-- keys within fixed bounds and refuses everything else, `dry_run` and the models' routes included.

-- The ids of the projects that start no run and merge nothing. The kill switch wins over it.
insert into factory.settings (key, value, updated_by, updated_at)
values ('paused_projects', '[]', 'migration', now())
on conflict (key) do nothing;
create policy app_read_pauses on factory.settings for select to factory_app
  using (key = 'paused_projects');

-- For `paused_projects` the value is one project's pause, {"projectId": "...", "paused": true}, so
-- two taps on two projects cannot undo each other. Answers false for a project that does not exist.
create function factory.app_change_setting(p_key text, p_value jsonb) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_current jsonb;
  v_next jsonb := p_value;
  v_number numeric;
  v_project text;
begin
  -- One change at a time, so each starts from the one before.
  select value into v_current from factory.settings where key = p_key for update;

  if p_key = 'kill_switch' then
    if jsonb_typeof(p_value) is distinct from 'boolean' then
      raise exception 'kill_switch must be true or false' using errcode = 'check_violation';
    end if;
  elsif p_key = 'paused_projects' then
    v_project := p_value ->> 'projectId';
    if v_project is null or jsonb_typeof(p_value -> 'paused') is distinct from 'boolean' then
      raise exception 'paused_projects takes one project and its pause' using errcode = 'check_violation';
    end if;
    if not exists (select from factory.projects where id::text = v_project) then
      return false;
    end if;
    v_next := coalesce(v_current, '[]') - v_project;
    if (p_value ->> 'paused')::boolean then
      v_next := v_next || jsonb_build_array(v_project);
    end if;
  elsif p_key in ('stall_phone_alert_after_minutes', 'failure_threshold', 'daily_spend_call_usd') then
    if jsonb_typeof(p_value) is distinct from 'number' then
      raise exception '% must be a number', p_key using errcode = 'check_violation';
    end if;
    v_number := (p_value #>> '{}')::numeric;
    if not (case p_key
      when 'stall_phone_alert_after_minutes' then v_number between 5 and 1440 and v_number = trunc(v_number)
      when 'failure_threshold' then v_number between 1 and 10 and v_number = trunc(v_number)
      else v_number between 1 and 1000
    end) then
      raise exception '% is outside its bounds', p_key using errcode = 'check_violation';
    end if;
  else
    raise exception 'the app cannot change this setting' using errcode = 'insufficient_privilege';
  end if;

  if v_next is distinct from v_current then
    -- The settings' own trigger logs it.
    insert into factory.settings (key, value, updated_by, updated_at)
    values (p_key, v_next, 'didi:app', now())
    on conflict (key) do update
      set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  end if;
  return true;
end
$$;
revoke all on function factory.app_change_setting(text, jsonb) from public;
grant execute on function factory.app_change_setting(text, jsonb) to factory_app;

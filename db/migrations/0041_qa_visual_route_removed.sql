-- 0041: QA's visual comparison (`qa:visual`) loses the route and the output token need 0038 gave it
-- (D-551, ADR 0120 slice 6a). Never edit an earlier migration; add a new one instead. A privileged
-- change for Didi's review. No new table, column, role or grant: it only changes two settings rows
-- in place, and the settings trigger records each change in settings_log.
--
-- Why: ADR 0120 slice 5b (D-550) took `qa:visual` out of the task types and QA's bot file, and the
-- runner's screen lock now checks the approved screens pixel for pixel instead. Slice 6a removed
-- the visual run's code, so no run asks for this route or this need any more. The two entries 0038
-- added (D-525) are now settings for a task type that does not exist.
--
-- What it changes, in one do block, each only where it is still exactly what 0038 added, so an
-- operator's own value is never removed:
-- - model_routing_policy.taskTypes."qa:visual" is removed while it is the entry 0038 added: one
--   candidate, nvidia/NVIDIA-Nemotron-3.5-Super-VL on deepinfra at standard, with onCapacity wait.
--   Any other entry, an operator's own, is left as it is with a NOTICE naming the task type. The
--   policy's version changes only when the entry was removed: 0040's 2026-12-07.1 becomes
--   2026-12-10.1, and any other version gets "+d551".
-- - model_output_token_needs."qa:visual" is removed while it is 16000, the need 0038 added. Any
--   other value is left as it is with a NOTICE. The map is flat, as in 0019, and has no version.
-- Where an entry is absent, nothing changes and no NOTICE is raised. So running this again changes
-- nothing.
--
-- Left as they are: model_catalog, with its nvidia/NVIDIA-Nemotron-3.5-Super-VL entry and its
-- version (0039's 2026-12-06.1). The entry prices a model; no route uses it now, and a catalog
-- entry with no route is harmless. "council:visual" still has no route (0038). Also every other
-- task type, and settings_log, which keeps the history of both entries.
--
-- Order: since slice 5b no run of type `qa:visual` starts, and the routing policy accepts entries
-- for any task type name, so this can run before or after the code of slice 6a deploys.
do $$
declare
  -- The entry 0038 added for "qa:visual".
  by_0038 constant jsonb := jsonb_build_object(
    'candidates',
    jsonb_build_array(jsonb_build_object(
      'provider', 'deepinfra', 'model', 'nvidia/NVIDIA-Nemotron-3.5-Super-VL', 'tier', 'standard')),
    'onCapacity', 'wait');
  policy jsonb;
  needs jsonb;
begin
  select value into policy from factory.settings where key = 'model_routing_policy';
  if jsonb_typeof(policy -> 'taskTypes') = 'object'
     and policy -> 'taskTypes' -> 'qa:visual' is not null then
    if policy -> 'taskTypes' -> 'qa:visual' is distinct from by_0038 then
      raise notice '0041 left model_routing_policy.taskTypes.qa:visual as it is: it is not the entry 0038 added';
    else
      policy := policy #- '{taskTypes,qa:visual}';
      policy := jsonb_set(policy, '{version}', to_jsonb(
        case when policy ->> 'version' = '2026-12-07.1' then '2026-12-10.1'
             else coalesce(policy ->> 'version', '') || '+d551' end));
      update factory.settings
        set value = policy, updated_by = 'migration', updated_at = now()
        where key = 'model_routing_policy';
    end if;
  end if;

  select value into needs from factory.settings where key = 'model_output_token_needs';
  if jsonb_typeof(needs) = 'object' and needs -> 'qa:visual' is not null then
    if needs -> 'qa:visual' is distinct from '16000'::jsonb then
      raise notice '0041 left model_output_token_needs.qa:visual as it is: it is not the need 0038 added';
    else
      needs := needs - 'qa:visual';
      update factory.settings
        set value = needs, updated_by = 'migration', updated_at = now()
        where key = 'model_output_token_needs';
    end if;
  end if;
end
$$;

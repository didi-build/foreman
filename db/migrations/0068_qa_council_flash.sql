-- 0068: QA's review and the Council move to DeepSeek V4.1 Flash on DeepInfra's Flex tier (D-666;
-- before, D-425). Never edit an earlier migration; add a new one instead. A privileged change for
-- Didi's review. No new table, column, role or grant: it only changes the model_routing_policy row
-- in place, and the settings trigger records the change in settings_log.
--
-- Why: DeepSeek V4 Pro was the largest part of December's DeepInfra bill (18.83 of 38.42 USD), and
-- V4.1 Flash answers these two jobs' weekly test cases better for far less. On 2026-12-31 Didi
-- asked to move them "to flash to lower costs". The evidence, both sets side by side (D-555), is in
-- D-666.
--
-- What it changes, in one do block, only where it is still as 0026 left it, so an operator's own
-- value is never replaced:
-- - model_routing_policy.taskTypes "qa:review" and "council" each become one candidate,
--   deepseek-ai/DeepSeek-V4.1-Flash-1017 on deepinfra at flex, with onCapacity wait. An entry that
--   is already the new one is left with no NOTICE; any other entry, an operator's own, is left as
--   it is with a NOTICE naming its task type. Nothing moves unless model_catalog lists the model
--   under deepinfra, since a route to a model the catalog does not price is refused (ADR 0114 hard
--   rule 2). The policy's version changes only when an entry moved: 0054's 2026-12-28.1 becomes
--   2026-12-31.1, and any other version gets "+d666".
-- So running this again changes nothing.
--
-- Left as they are: triage, on Kimi K2.6 at Standard (D-566), which does better than Flash on
-- Triage's open cases; the app's chat (D-609); model_catalog, which has listed the model since
-- 0027; model_output_token_needs; and model_eval.
--
-- The hard rules (ADR 0114): rule 1, the model is of family deepseek, and the builders run on qwen
-- and minimax, so QA stays independent by family (D-452); rule 2, the catalog prices the model at
-- Flex; rule 3, DeepInfra hosts it itself (D-208); rule 4, both task types need 16000 output
-- tokens, below the model's cap of 16,384. The same images, bot files and keys serve it.
do $$
declare
  flash constant text := 'deepseek-ai/DeepSeek-V4.1-Flash-1017';
  by_0026 constant jsonb := '{
    "candidates": [
      { "provider": "deepinfra", "model": "deepseek-ai/DeepSeek-V4-Pro-0813", "tier": "flex" }
    ],
    "onCapacity": "wait"
  }';
  moved constant jsonb := jsonb_build_object(
    'candidates',
    jsonb_build_array(jsonb_build_object('provider', 'deepinfra', 'model', flash, 'tier', 'flex')),
    'onCapacity', 'wait');
  catalog jsonb;
  policy jsonb;
  task_type text;
  changed boolean := false;
begin
  select value into catalog from factory.settings where key = 'model_catalog';
  select value into policy from factory.settings where key = 'model_routing_policy';
  if jsonb_typeof(policy -> 'taskTypes') = 'object' then
    foreach task_type in array array['qa:review', 'council'] loop
      if policy -> 'taskTypes' -> task_type is distinct from by_0026 then
        if policy -> 'taskTypes' -> task_type is distinct from moved then
          raise notice '0068 left model_routing_policy.taskTypes.% as it is: it is not the entry 0026 set',
            task_type;
        end if;
      elsif catalog -> 'models' -> flash ->> 'provider' is distinct from 'deepinfra' then
        raise notice '0068 moved no route for %: model_catalog lists no % under deepinfra',
          task_type, flash;
      else
        policy := jsonb_set(policy, array['taskTypes', task_type], moved);
        changed := true;
      end if;
    end loop;
    if changed then
      policy := jsonb_set(policy, '{version}', to_jsonb(
        case when policy ->> 'version' = '2026-12-28.1' then '2026-12-31.1'
             else coalesce(policy ->> 'version', '') || '+d666' end));
      update factory.settings
        set value = policy, updated_by = 'migration', updated_at = now()
        where key = 'model_routing_policy';
    end if;
  end if;
end
$$;

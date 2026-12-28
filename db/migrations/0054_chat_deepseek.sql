-- 0054: The app's chat moves to DeepSeek V4 Pro on DeepInfra (D-609; before, D-595). Never edit an
-- earlier migration; add a new one instead. A privileged change for Didi's review. No new table,
-- column, role or grant: it only changes the model_routing_policy row in place, and the settings
-- trigger records the change in settings_log.
--
-- Why: 0050 put the chat on Claude Sonnet 5.5, which needs an Anthropic key. On 2026-12-28 Didi
-- asked for DeepInfra instead, for its cost and as a step towards hosting models ourselves. QA's
-- review and the Council already run on this model there (0026).
--
-- What it changes, in one do block, only where it is still as 0050 left it, so an operator's own
-- value is never replaced:
-- - model_routing_policy.taskTypes.chat becomes one candidate, deepseek-ai/DeepSeek-V4-Pro-0813 on
--   deepinfra at standard, with onCapacity wait. Standard and not Flex, since Didi waits for each
--   answer (ADR 0128). An entry that is already the new one is left with no NOTICE; any other
--   entry, an operator's own, is left as it is with a NOTICE. It moves only while model_catalog
--   lists the model under deepinfra, since a route to a model the catalog does not price is refused
--   (ADR 0114 hard rule 2). The policy's version changes only when the entry moved: 0050's
--   2026-12-22.1 becomes 2026-12-28.1, and any other version gets "+d609".
-- So running this again changes nothing.
--
-- The hard rules (ADR 0114): the catalog prices the model at Standard since 0026 (1.30 USD input,
-- 0.10 cached input and 2.60 output per million tokens; the same in DeepInfra's list on
-- 2026-12-28), DeepInfra is approved for the models it hosts itself (D-208), and the chat's need of
-- 8000 output tokens is below the model's cap of 16,384. The key is still the chat's own, a Secret
-- in the cluster, and infra/kubernetes/platform.ts sends the chat's proxy to the same provider.
do $$
declare
  deepseek constant text := 'deepseek-ai/DeepSeek-V4-Pro-0813';
  by_0050 constant jsonb := '{
    "candidates": [{ "provider": "anthropic", "model": "claude-sonnet-5-5", "tier": "standard" }],
    "onCapacity": "wait"
  }';
  moved constant jsonb := jsonb_build_object(
    'candidates',
    jsonb_build_array(jsonb_build_object(
      'provider', 'deepinfra', 'model', deepseek, 'tier', 'standard')),
    'onCapacity', 'wait');
  catalog jsonb;
  policy jsonb;
begin
  select value into catalog from factory.settings where key = 'model_catalog';
  select value into policy from factory.settings where key = 'model_routing_policy';
  if jsonb_typeof(policy -> 'taskTypes') = 'object' then
    if policy -> 'taskTypes' -> 'chat' is distinct from by_0050 then
      if policy -> 'taskTypes' -> 'chat' is distinct from moved then
        raise notice '0054 left model_routing_policy.taskTypes.chat as it is: it is not the entry 0050 set';
      end if;
    elsif catalog -> 'models' -> deepseek ->> 'provider' is distinct from 'deepinfra' then
      raise notice '0054 moved no route for the chat: model_catalog lists no % under deepinfra',
        deepseek;
    else
      policy := jsonb_set(policy, '{taskTypes,chat}', moved);
      policy := jsonb_set(policy, '{version}', to_jsonb(
        case when policy ->> 'version' = '2026-12-22.1' then '2026-12-28.1'
             else coalesce(policy ->> 'version', '') || '+d609' end));
      update factory.settings
        set value = policy, updated_by = 'migration', updated_at = now()
        where key = 'model_routing_policy';
    end if;
  end if;
end
$$;

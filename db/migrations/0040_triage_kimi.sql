-- 0040: Triage moves to Kimi K2.6 on DeepInfra's Flex tier (D-531, D-249; Flex by default, D-207).
-- Never edit an earlier migration; add a new one instead. A privileged change for Didi's review.
-- No new table, column, role or grant: it only changes the model_routing_policy row in place, and
-- the settings trigger records the change in settings_log.
--
-- Why: on 2026-12-07 Anthropic refused Triage's runs with HTTP 401 (authentication_error), first
-- with foreman-app's own key and then with the shared key (D-499), so the chat v1 plan for
-- foreman-app went to the Council and back to Didi twice. Didi chose to move Triage onto DeepInfra,
-- the provider QA's review, the Council and the builders already use: "let's move triage into
-- deepinfra please". D-451 moved Triage back to Claude Sonnet "until an open model passes Triage in
-- the weekly test"; D-249 picks the model by that measured bar, not by its size. The weekly model
-- test's Triage cases (ADR 0117; triage-helper-then-page, triage-slugify-plan and
-- triage-truncate-plan), the weeks of 2026-11-15 to 2026-12-06, read from
-- factory.model_eval_results:
-- - moonshotai/Kimi-K2.6: 10 of 12 correct (2, 3, 3 and 2 of 3). Both misses were answers the
--   schema rejected (unusable), which the runner catches and Triage runs again; never a wrong
--   item count.
-- - deepseek-ai/DeepSeek-V4.1-Flash-1017: 6 of 12, its misses all wrong item counts.
-- - deepseek-ai/DeepSeek-V4-Pro-0813: 4 of 12, its misses wrong item counts and two rejected
--   answers.
-- - claude-sonnet-5-5, the baseline, 6 of 6 in its two weeks.
-- A wrong item count is a plan split into the wrong number of items, which no check catches; a
-- rejected answer is caught. So Kimi K2.6, at Flex like every DeepInfra route but QA's visual
-- comparison: under 0.02 USD for a Triage run of about 14,000 input and 2,000 output tokens.
--
-- What it changes, in one do block, only where it is still as the migrations before left it, so an
-- operator's own value is never replaced:
-- - model_routing_policy.taskTypes.triage becomes one candidate, moonshotai/Kimi-K2.6 on deepinfra
--   at flex, with onCapacity wait, only while it is still exactly the entry 0029 set (Claude Sonnet
--   5.5 on anthropic at standard, wait). No later migration changed it. An entry that is already
--   the new one is left with no NOTICE; any other entry, an operator's own, is left as it is with a
--   NOTICE naming the task type. It moves only while model_catalog lists the model under deepinfra,
--   since a route to a model the catalog does not price is refused (ADR 0114 hard rule 2);
--   otherwise a NOTICE says 0040 moved no route. The policy's version changes only when the entry
--   moved: 0039's 2026-12-06.1 becomes 2026-12-07.1, and any other version gets "+d531".
-- So running this again changes nothing.
--
-- Left as they are: model_catalog, which has listed Kimi K2.6 since 0027 (DeepInfra's prices read
-- on 2026-11-19: Flex 0.6 input, 0.12 cached input and 2.8 output USD per million tokens, family
-- kimi, resold false, output cap 16,384); every other task type; model_output_token_needs; and
-- model_eval, which keeps testing Kimi K2.6 each week with the other two open models.
--
-- The hard rules for Triage on Kimi K2.6 (ADR 0114):
-- - Rule 1, QA independence, applies to QA's runs only; Triage is not compared with anything.
-- - Rule 2, a known price: the catalog entry prices Flex, the tier the route asks for.
-- - Rule 3, an approved provider: DeepInfra is approved for the models it hosts itself (D-208),
--   and the entry is resold false.
-- - Rule 4, the output cap: Triage needs 16000 output tokens, below the model's cap of 16,384.
--
-- The Triage bot file (contracts/bots/triage.yaml) already lists deepinfra, with the project's key
-- at projects/{project}/models/deepinfra (or the shared key, D-499) and its answer as a tool
-- (messages_api, O-152), as Triage had on DeepSeek V4 Pro under 0026. Nothing else changes for the
-- bot, and nothing needs to reach the cluster first.
do $$
declare
  kimi constant text := 'moonshotai/Kimi-K2.6';
  -- The entry 0029 set for "triage" (the entry 0005 seeded).
  by_0029 constant jsonb := '{
    "candidates": [{ "provider": "anthropic", "model": "claude-sonnet-5-5", "tier": "standard" }],
    "onCapacity": "wait"
  }';
  moved constant jsonb := jsonb_build_object(
    'candidates',
    jsonb_build_array(jsonb_build_object('provider', 'deepinfra', 'model', kimi, 'tier', 'flex')),
    'onCapacity', 'wait');
  catalog jsonb;
  policy jsonb;
begin
  select value into catalog from factory.settings where key = 'model_catalog';
  select value into policy from factory.settings where key = 'model_routing_policy';
  if jsonb_typeof(policy -> 'taskTypes') = 'object' then
    if policy -> 'taskTypes' -> 'triage' is distinct from by_0029 then
      if policy -> 'taskTypes' -> 'triage' is distinct from moved then
        raise notice '0040 left model_routing_policy.taskTypes.triage as it is: it is not the entry 0029 set';
      end if;
    elsif catalog -> 'models' -> kimi ->> 'provider' is distinct from 'deepinfra' then
      raise notice '0040 moved no route for triage: model_catalog lists no % under deepinfra',
        kimi;
    else
      policy := jsonb_set(policy, '{taskTypes,triage}', moved);
      policy := jsonb_set(policy, '{version}', to_jsonb(
        case when policy ->> 'version' = '2026-12-06.1' then '2026-12-07.1'
             else coalesce(policy ->> 'version', '') || '+d531' end));
      update factory.settings
        set value = policy, updated_by = 'migration', updated_at = now()
        where key = 'model_routing_policy';
    end if;
  end if;
end
$$;

-- 0045: Triage stays on Kimi K2.6 on DeepInfra, but at the Standard tier instead of Flex (D-566).
-- Never edit an earlier migration; add a new one instead. A privileged change for Didi's review.
-- No new table, column, role or grant: it only changes the model_routing_policy row in place, and
-- the settings trigger records the change in settings_log.
--
-- Why: on 2026-12-14 the chat v1 plan for foreman-app went through five Triage runs on Kimi K2.6 at
-- Flex (D-531). Three of them ended with "the model endpoint could not be reached" after 3 to 5
-- turns. The other two were answers the runner rejected: a path that came from the plan's own
-- text, and a missing field. Each pair of failed runs went to the Council and back to Didi. The
-- Council's runs on the same project key, on DeepSeek V4 Pro at Flex, answered every time, so the
-- key and the balance were fine. Flex is DeepInfra's lower-priority tier, served when there is
-- spare capacity, and a request it drops mid-run ends the run. Didi chose to keep the model and
-- move the tier (2026-12-14: "Kimi on DeepInfra Standard"), over Claude Sonnet on Anthropic, whose
-- keys Anthropic refused on 2026-12-07 (D-531, N-125), and over DeepSeek V4.1 Flash, which got 6
-- of 12 Triage cases right in the weekly test against Kimi's 10 of 12.
--
-- Cost: the catalog has priced Kimi K2.6 at Standard since 0027 (0.75 input, 0.15 cached input
-- and 3.5 output USD per million tokens, 25% above Flex). A Triage run of about 14,000 input and
-- 2,000 output tokens costs about 0.018 USD instead of 0.014. The run's cap stays 3 USD (D-532).
--
-- What it changes, in one do block, only where it is still as the migrations before left it, so
-- an operator's own value is never replaced:
-- - model_routing_policy.taskTypes.triage becomes Kimi K2.6 on deepinfra at standard, with
--   onCapacity wait, only while it is still exactly the entry 0040 set (the same model at flex).
--   An entry that is already the new one is left with no NOTICE; any other entry, an operator's
--   own, is left as it is with a NOTICE naming the task type. The policy's version changes only
--   when the entry moved: 0041's 2026-12-10.1 becomes 2026-12-15.1, and any other version gets
--   "+d566".
-- So running this again changes nothing.
--
-- Left as they are: model_catalog, model_output_token_needs, every other task type, and the
-- weekly model test, which keeps testing Kimi K2.6 at Flex with the other open models.
--
-- The hard rules for Triage on Kimi K2.6 (ADR 0114) hold as under 0040: rule 2, a known price,
-- since the catalog entry prices Standard; rule 3, DeepInfra hosts the model itself (resold
-- false); rule 4, Triage's 16000 output tokens are below the model's cap of 16,384. Rule 1 applies
-- to QA's runs only.
do $$
declare
  kimi constant text := 'moonshotai/Kimi-K2.6';
  by_0040 constant jsonb := jsonb_build_object(
    'candidates',
    jsonb_build_array(jsonb_build_object('provider', 'deepinfra', 'model', kimi, 'tier', 'flex')),
    'onCapacity', 'wait');
  moved constant jsonb := jsonb_build_object(
    'candidates',
    jsonb_build_array(
      jsonb_build_object('provider', 'deepinfra', 'model', kimi, 'tier', 'standard')),
    'onCapacity', 'wait');
  policy jsonb;
begin
  select value into policy from factory.settings where key = 'model_routing_policy';
  if jsonb_typeof(policy -> 'taskTypes') = 'object' then
    if policy -> 'taskTypes' -> 'triage' is distinct from by_0040 then
      if policy -> 'taskTypes' -> 'triage' is distinct from moved then
        raise notice '0045 left model_routing_policy.taskTypes.triage as it is: it is not the entry 0040 set';
      end if;
    else
      policy := jsonb_set(policy, '{taskTypes,triage}', moved);
      policy := jsonb_set(policy, '{version}', to_jsonb(
        case when policy ->> 'version' = '2026-12-10.1' then '2026-12-15.1'
             else coalesce(policy ->> 'version', '') || '+d566' end));
      update factory.settings
        set value = policy, updated_by = 'migration', updated_at = now()
        where key = 'model_routing_policy';
    end if;
  end if;
end
$$;

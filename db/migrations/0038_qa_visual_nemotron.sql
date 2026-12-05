-- 0038: QA's visual comparison (`qa:visual`) gets its first route, NVIDIA Nemotron 3.5 Super VL on
-- DeepInfra at Standard (D-525, D-249, N-57). Never edit an earlier migration; add a new one
-- instead. A privileged change for Didi's review. No new table, column, role or grant: it only
-- changes three settings rows in place, and the settings trigger records each change in
-- settings_log.
--
-- Why: until now `qa:visual` had no route, so the runner refused every visual comparison
-- (not_admitted, no_route), with settings problems naming the missing model_routing_policy.taskTypes
-- and model_output_token_needs entries. D-249 picks the model by our own measured bar, not by its
-- size. The vision model test after D-524 (docs/costs.md section 7: 20 synthetic pairs, each run 3
-- times, 2026-12-05) gave:
-- - nvidia/NVIDIA-Nemotron-3.5-Super-VL: no false pass, no false fail, consistency 0.90, 1.7% of
--   answers unusable, about 0.0013 USD per comparison.
-- - deepseek-ai/DeepSeek-V4.1-Flash-1017: no false pass, no false fail, but consistency 0.40, 8.3%
--   of answers unusable, and cannot_tell on 13% of runs, on identical pairs.
-- - Qwen/Qwen3.8-27B: no false pass, no false fail, consistency 0.60, and 12% of its calls failed.
-- The same 20 pairs through the Messages API image's own loop, on DeepInfra's Anthropic endpoint
-- with the answer tool a DeepInfra route uses (O-152) and the second try (D-524), gave the right
-- answer on all 20. Didi chose Nemotron on 2026-12-05 (D-525).
--
-- What it changes, in one do block, each only where nothing is set yet, so an operator's own value
-- is never replaced:
-- - model_catalog.models gains nvidia/NVIDIA-Nemotron-3.5-Super-VL, family nemotron, where no entry
--   has that id. Its prices were read on 2026-12-05 from DeepInfra's public model list
--   (api.deepinfra.com/models/list), each list field as given: cents_per_input_token 0.000015,
--   cents_per_output_token 0.00005, rate_per_input_token_cached 0.13333333,
--   rate_per_service_tier_flex null (no Flex), rate_per_input_token_cache_write null, is_partner
--   false (DeepInfra hosts it itself), max_tokens 262144 (its context). In US dollars per million
--   tokens: 0.15 input, 0.02 cached input, 0.50 output. The entry lists only Standard. DeepInfra
--   lists no cache-write price, so the entry has none and a cache write is priced at the input rate
--   (O-26). Its output cap is 16,384 tokens per response, the DeepInfra cap the catalog records
--   (O-147). The catalog's version changes only when the entry was added: 0027's 2026-11-19.1
--   becomes 2026-12-05.1, and any other version gets "+d525" at its end.
-- - model_routing_policy.taskTypes."qa:visual" becomes one candidate, the model on deepinfra at
--   standard, with onCapacity wait, only where the policy has no "qa:visual" entry. An entry that
--   is already this one is left with no NOTICE; any other entry, an operator's own, is left as it is
--   with a NOTICE naming the task type. It is added only while model_catalog lists the model under
--   deepinfra, since a route to a model the catalog does not price is refused (ADR 0114 hard rule
--   2); otherwise a NOTICE says 0038 added no route. The policy's version changes only when the
--   entry was added: 0029's 2026-11-21.1 becomes 2026-12-05.1, and any other version gets "+d525".
-- - model_output_token_needs."qa:visual" becomes 16000, only where the key is absent. The map is
--   flat, as in 0019, and has no version.
-- So running this again changes nothing.
--
-- Left as it is: "council:visual" still has no route. The model test did not measure the Council's
-- call on a visual approval (D-270), so no model has met D-249's bar for it yet.
--
-- The hard rules for `qa:visual` on Nemotron (ADR 0114):
-- - Rule 1, QA independence, by model family since 0029 (D-452). The family nemotron differs from
--   the Developer's and the Designer's qwen (Qwen3 Coder, 0024) and from the close runs' claude
--   (0019), so a visual comparison after any of them has a route. Qwen3.8 27B, also tested, is of
--   the family qwen, the Designer's, so it would be refused on the design track.
-- - Rule 2, a known price: the entry above prices Standard, the tier the route asks for.
-- - Rule 3, an approved provider: DeepInfra is approved for the models it hosts itself (D-208), and
--   this entry is resold false.
-- - Rule 4, the output cap: the need of 16000 is below the model's cap of 16,384.
-- The merge guard and the visual record check keep their own model id check (D-158), which a
-- different family always passes.
--
-- The QA bot file (contracts/bots/qa.yaml) already lists deepinfra, with the project's key at
-- projects/{project}/models/deepinfra, the key QA's review already uses. Nothing else changes for
-- the bot.
--
-- Order: the route must not reach the cluster before the Messages API image that carries D-524's
-- second try for the visual answer. This migration ships in the same change as that image's pin in
-- infra/kubernetes/settings/agent-runs.json (agentImages."claude-api"), so both deploy together;
-- the Windmill deploy carries the pin to agent runs. Approve the Windmill deploy before the
-- migrations job.
do $$
declare
  nemotron constant text := 'nvidia/NVIDIA-Nemotron-3.5-Super-VL';
  nemotron_entry constant jsonb := '{
    "provider": "deepinfra",
    "family": "nemotron",
    "tiers": ["standard"],
    "pricePerMTok": {
      "standard": { "input": 0.15, "cachedInput": 0.02, "output": 0.5 }
    },
    "maxOutputTokens": 16384,
    "resold": false,
    "priceSource": "DeepInfra public model list (api.deepinfra.com/models/list): input and output prices and the cached input rate",
    "priceReadOn": "2026-12-05"
  }';
  -- The entry this migration adds for "qa:visual".
  visual_entry constant jsonb := jsonb_build_object(
    'candidates',
    jsonb_build_array(jsonb_build_object('provider', 'deepinfra', 'model', nemotron, 'tier', 'standard')),
    'onCapacity', 'wait');
  catalog jsonb;
  policy jsonb;
  needs jsonb;
begin
  select value into catalog from factory.settings where key = 'model_catalog';
  if jsonb_typeof(catalog -> 'models') = 'object' and catalog -> 'models' -> nemotron is null then
    catalog := jsonb_set(catalog, array['models', nemotron], nemotron_entry);
    catalog := jsonb_set(catalog, '{version}', to_jsonb(
      case when catalog ->> 'version' = '2026-11-19.1' then '2026-12-05.1'
           else coalesce(catalog ->> 'version', '') || '+d525' end));
    update factory.settings
      set value = catalog, updated_by = 'migration', updated_at = now()
      where key = 'model_catalog';
  end if;

  select value into policy from factory.settings where key = 'model_routing_policy';
  if jsonb_typeof(policy -> 'taskTypes') = 'object' then
    if policy -> 'taskTypes' -> 'qa:visual' is not null then
      if policy -> 'taskTypes' -> 'qa:visual' is distinct from visual_entry then
        raise notice '0038 left model_routing_policy.taskTypes.qa:visual as it is: it already has an entry';
      end if;
    elsif catalog -> 'models' -> nemotron ->> 'provider' is distinct from 'deepinfra' then
      raise notice '0038 added no route for qa:visual: model_catalog lists no % under deepinfra',
        nemotron;
    else
      policy := jsonb_set(policy, '{taskTypes,qa:visual}', visual_entry);
      policy := jsonb_set(policy, '{version}', to_jsonb(
        case when policy ->> 'version' = '2026-11-21.1' then '2026-12-05.1'
             else coalesce(policy ->> 'version', '') || '+d525' end));
      update factory.settings
        set value = policy, updated_by = 'migration', updated_at = now()
        where key = 'model_routing_policy';
    end if;
  end if;

  select value into needs from factory.settings where key = 'model_output_token_needs';
  if jsonb_typeof(needs) = 'object' and needs -> 'qa:visual' is null then
    needs := jsonb_set(needs, '{qa:visual}', '16000'::jsonb);
    update factory.settings
      set value = needs, updated_by = 'migration', updated_at = now()
      where key = 'model_output_token_needs';
  end if;
end
$$;

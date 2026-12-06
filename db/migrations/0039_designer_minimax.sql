-- 0039: the Designer moves to MiniMax M3 on DeepInfra's Flex tier (D-527, D-249; Flex by default,
-- D-207). Never edit an earlier migration; add a new one instead. A privileged change for Didi's
-- review. No new table, column, role or grant: it only changes two settings rows in place, and
-- the settings trigger records each change in settings_log.
--
-- Why: D-249 picks a model by our own measured bar, not by its size. The Designer model bake-off
-- (2026-12-06) gave four open models the same design item ("the chat on a phone", with
-- foreman-app's brief) through the real OpenCode image path at Standard, with production's config,
-- permissions and instructions:
-- - MiniMaxAI/MiniMax-M3 wrote 3 options in 80 turns, 11.1 minutes, 0.1949 USD. It ended at the
--   bake-off's limit of 80 turns; the bot file allows 100.
-- - Qwen/Qwen3-Coder-480B-A35B-Instruct-Turbo, the Designer's model since 0024, wrote 3 options in
--   16 turns, 2.9 minutes, 0.0376 USD, with no dark version on any page and one page wider than
--   the 375 px phone.
-- - zai-org/GLM-5.3 wrote nothing in three attempts: its reasoning used its whole output limit,
--   also at 32,000 tokens.
-- - moonshotai/Kimi-K2.7-Code wrote nothing in two attempts, the same way. The id is deprecated,
--   and DeepInfra answers it with Kimi K3, at about 4 times the price.
-- Didi judged the options blind and picked MiniMax M3 on 2026-12-06: "A by a long shot". Didi
-- chose Flex the same day, as for the Designer today: 20% cheaper, with waits for capacity.
-- Neither model committed or pushed its work; D-526 makes the wrapper do that.
--
-- What it changes, in one do block, each only where it is still as the migrations before left it,
-- so an operator's own value is never replaced:
-- - model_catalog.models gains MiniMaxAI/MiniMax-M3, family minimax, where no entry has that id.
--   Its prices were read on 2026-12-06 from DeepInfra's public model list
--   (api.deepinfra.com/models/list), each list field as given: cents_per_input_token 0.000028,
--   cents_per_output_token 0.00011, rate_per_input_token_cached 0.2,
--   rate_per_service_tier_flex 0.8, rate_per_input_token_cache_write null, is_partner false
--   (DeepInfra hosts it itself), max_tokens 524288 (its context), not deprecated. In US dollars
--   per million tokens: 0.28 input, 0.056 cached input, 1.10 output, and Flex at 0.8 times each
--   (0.224, 0.0448 and 0.88). DeepInfra lists no cache-write price, so the entry has none and a
--   cache write is priced at the input rate (O-26). Its output cap is 16,384 tokens per response,
--   the DeepInfra cap the catalog records (O-147). The catalog's version changes only when the
--   entry was added: 0038's 2026-12-05.1 becomes 2026-12-06.1, and any other version gets "+d527"
--   at its end.
-- - model_routing_policy.taskTypes.designer becomes one candidate, the model on deepinfra at flex,
--   with onCapacity wait, only while it is still exactly the entry 0024 set (Qwen3 Coder on
--   deepinfra at flex, wait). No later migration changed it. An entry that is already the new one
--   is left with no NOTICE; any other entry, an operator's own, is left as it is with a NOTICE
--   naming the task type. It moves only while model_catalog lists the model under deepinfra, since
--   a route to a model the catalog does not price is refused (ADR 0114 hard rule 2); otherwise a
--   NOTICE says 0039 moved no route. The policy's version changes only when the entry moved:
--   0038's 2026-12-05.1 becomes 2026-12-06.1, and any other version gets "+d527".
-- So running this again changes nothing.
--
-- Left as they are: "designer:close", whose code never calls the model (D-318, D-324);
-- "developer:code" and "developer:infra", still on Qwen3 Coder; every other task type; and
-- model_output_token_needs: the Designer needs 16000 output tokens, below the model's cap.
--
-- The hard rules for the Designer on MiniMax M3 (ADR 0114):
-- - Rule 1, QA independence, by model family since 0029 (D-452). QA's review runs on the family
--   deepseek (DeepSeek V4 Pro, 0026) and QA's visual comparison on the family nemotron (0038).
--   The family minimax differs from both, so QA after a Designer run still has a route, as it does
--   after the Developer's qwen and the close runs' claude (0019).
-- - Rule 2, a known price: the entry above prices Flex, the tier the route asks for, and Standard.
-- - Rule 3, an approved provider: DeepInfra is approved for the models it hosts itself (D-208), and
--   this entry is resold false.
-- - Rule 4, the output cap: the need of 16000 is below the model's cap of 16,384.
--
-- The Designer bot file (contracts/bots/designer.yaml) already lists deepinfra, with the project's
-- key at projects/{project}/models/deepinfra, the key the Designer already uses. Nothing else
-- changes for the bot.
--
-- Order: this migration ships in the same change as the pin of the OpenCode image that carries
-- D-526 (agentImages.opencode in infra/kubernetes/settings/agent-runs.json), so the first runs on
-- MiniMax M3 have their work committed and pushed by the wrapper. The Windmill deploy carries the
-- pin to agent runs. Approve the Windmill deploy before the migrations job.
do $$
declare
  minimax constant text := 'MiniMaxAI/MiniMax-M3';
  qwen constant text := 'Qwen/Qwen3-Coder-480B-A35B-Instruct-Turbo';
  minimax_entry constant jsonb := '{
    "provider": "deepinfra",
    "family": "minimax",
    "tiers": ["standard", "flex"],
    "pricePerMTok": {
      "standard": { "input": 0.28, "cachedInput": 0.056, "output": 1.1 },
      "flex": { "input": 0.224, "cachedInput": 0.0448, "output": 0.88 }
    },
    "maxOutputTokens": 16384,
    "resold": false,
    "priceSource": "DeepInfra public model list (api.deepinfra.com/models/list): input and output prices, the cached input rate and the Flex rate",
    "priceReadOn": "2026-12-06"
  }';
  -- The entry 0024 set for "designer".
  by_0024 constant jsonb := jsonb_build_object(
    'candidates',
    jsonb_build_array(jsonb_build_object('provider', 'deepinfra', 'model', qwen, 'tier', 'flex')),
    'onCapacity', 'wait');
  moved constant jsonb := jsonb_build_object(
    'candidates',
    jsonb_build_array(jsonb_build_object('provider', 'deepinfra', 'model', minimax, 'tier', 'flex')),
    'onCapacity', 'wait');
  catalog jsonb;
  policy jsonb;
begin
  select value into catalog from factory.settings where key = 'model_catalog';
  if jsonb_typeof(catalog -> 'models') = 'object' and catalog -> 'models' -> minimax is null then
    catalog := jsonb_set(catalog, array['models', minimax], minimax_entry);
    catalog := jsonb_set(catalog, '{version}', to_jsonb(
      case when catalog ->> 'version' = '2026-12-05.1' then '2026-12-06.1'
           else coalesce(catalog ->> 'version', '') || '+d527' end));
    update factory.settings
      set value = catalog, updated_by = 'migration', updated_at = now()
      where key = 'model_catalog';
  end if;

  select value into policy from factory.settings where key = 'model_routing_policy';
  if jsonb_typeof(policy -> 'taskTypes') = 'object' then
    if policy -> 'taskTypes' -> 'designer' is distinct from by_0024 then
      if policy -> 'taskTypes' -> 'designer' is distinct from moved then
        raise notice '0039 left model_routing_policy.taskTypes.designer as it is: it is not the entry 0024 set';
      end if;
    elsif catalog -> 'models' -> minimax ->> 'provider' is distinct from 'deepinfra' then
      raise notice '0039 moved no route for designer: model_catalog lists no % under deepinfra',
        minimax;
    else
      policy := jsonb_set(policy, '{taskTypes,designer}', moved);
      policy := jsonb_set(policy, '{version}', to_jsonb(
        case when policy ->> 'version' = '2026-12-05.1' then '2026-12-06.1'
             else coalesce(policy ->> 'version', '') || '+d527' end));
      update factory.settings
        set value = policy, updated_by = 'migration', updated_at = now()
        where key = 'model_routing_policy';
    end if;
  end if;
end
$$;

-- 0071: The weekly model test names the models for all seven jobs (ADR 0141, D-671). Never edit an
-- earlier migration; add a new one instead. A privileged change for Didi's review. No new table,
-- column, role or grant, and no personal data: it only changes the rows of two settings.
--
-- Why: Didi, 2026-12-31, asked for every persona and the chat in the test, with the model in use
-- and the cheaper ones each week and the dearer ones each month. The runner picks which of the
-- setting's models run in a week (src/core/model-eval-pick.ts), so this names them all once.
--
-- What it changes, each only where it is still as earlier migrations left it:
-- - model_catalog gets MiMo V2.6 Pro and GLM 5.3 Flash, which DeepInfra hosts itself, at Standard
--   only since it lists no Flex rate for them. No task type is routed to either.
-- - model_eval.weekly gets those two, the builders' models, and each model's jobs. DeepSeek V4 Pro
--   stays only for the chat, which runs on it: V4.1 Flash does the other three jobs better for a
--   fraction of the price (D-666). The weekly cap, the three passes and Claude's baseline stay.
-- An operator's own value is left as it is, with a NOTICE. Running this again changes nothing.
--
-- Cost: an estimate of about 8 USD a month instead of about 15, before Claude's baseline.
do $$
declare
  source constant text := 'DeepInfra public model list (api.deepinfra.com/models/list): input and output prices and the cached input rate';
  entries constant jsonb := jsonb_build_object(
    'XiaomiMiMo/MiMo-V2.6-Pro', jsonb_build_object(
      'provider', 'deepinfra',
      'family', 'mimo',
      'tiers', '["standard"]'::jsonb,
      'pricePerMTok', '{
        "standard": { "input": 0.387, "cachedInput": 0.00324, "output": 0.783 }
      }'::jsonb,
      'maxOutputTokens', 16384,
      'resold', false,
      'priceSource', source,
      'priceReadOn', '2026-12-31'),
    'zai-org/GLM-5.3-Flash', jsonb_build_object(
      'provider', 'deepinfra',
      'family', 'glm',
      'tiers', '["standard"]'::jsonb,
      'pricePerMTok', '{
        "standard": { "input": 0.15, "cachedInput": 0.03, "output": 0.5 }
      }'::jsonb,
      'maxOutputTokens', 16384,
      'resold', false,
      'priceSource', source,
      'priceReadOn', '2026-12-31'));
  by_0027 constant jsonb := '[
    { "model": "deepseek-ai/DeepSeek-V4-Pro-0813", "provider": "deepinfra", "tier": "flex",
      "roles": ["qa", "triage", "council"] },
    { "model": "deepseek-ai/DeepSeek-V4.1-Flash-1017", "provider": "deepinfra", "tier": "flex",
      "roles": ["qa", "triage", "council"] },
    { "model": "moonshotai/Kimi-K2.6", "provider": "deepinfra", "tier": "flex",
      "roles": ["qa", "triage", "council"] }
  ]';
  every_job constant jsonb := '[
    { "model": "deepseek-ai/DeepSeek-V4-Pro-0813", "provider": "deepinfra", "tier": "flex",
      "roles": ["chat"] },
    { "model": "deepseek-ai/DeepSeek-V4.1-Flash-1017", "provider": "deepinfra", "tier": "flex",
      "roles": ["qa", "triage", "council", "chat"] },
    { "model": "moonshotai/Kimi-K2.6", "provider": "deepinfra", "tier": "flex",
      "roles": ["qa", "triage", "council", "chat", "developer", "platform", "designer"] },
    { "model": "XiaomiMiMo/MiMo-V2.6-Pro", "provider": "deepinfra", "tier": "standard",
      "roles": ["qa", "triage", "council", "chat", "developer", "platform", "designer"] },
    { "model": "zai-org/GLM-5.3-Flash", "provider": "deepinfra", "tier": "standard",
      "roles": ["qa", "triage", "council", "chat", "developer", "platform", "designer"] },
    { "model": "Qwen/Qwen3-Coder-480B-A35B-Instruct-Turbo", "provider": "deepinfra", "tier": "flex",
      "roles": ["developer", "platform"] },
    { "model": "MiniMaxAI/MiniMax-M3", "provider": "deepinfra", "tier": "flex",
      "roles": ["developer", "platform", "designer"] }
  ]';
  catalog jsonb;
  setting jsonb;
  model text;
  added boolean := false;
begin
  select value into catalog from factory.settings where key = 'model_catalog';
  if jsonb_typeof(catalog -> 'models') = 'object' then
    for model in select jsonb_object_keys(entries) order by 1 loop
      if catalog -> 'models' -> model is null then
        catalog := jsonb_set(catalog, array['models', model], entries -> model);
        added := true;
      end if;
    end loop;
    if added then
      catalog := jsonb_set(catalog, '{version}', to_jsonb(
        case when catalog ->> 'version' = '2026-12-06.1' then '2026-12-31.1'
             else coalesce(catalog ->> 'version', '') || '+d671' end));
      update factory.settings
        set value = catalog, updated_by = 'migration', updated_at = now()
        where key = 'model_catalog';
    end if;
  end if;

  select value into setting from factory.settings where key = 'model_eval';
  if setting -> 'weekly' = by_0027 then
    update factory.settings
      set value = jsonb_set(setting, '{weekly}', every_job),
          updated_by = 'migration', updated_at = now()
      where key = 'model_eval';
  elsif setting -> 'weekly' is distinct from every_job then
    raise notice '0071 left model_eval.weekly as it is: it is not the list 0027 set';
  end if;
end
$$;

-- 0042: the weekly model test runs its set three times a week, one Job per pass (D-553, ADR 0117
-- amendment of 2026-12-12). Never edit an earlier migration; add a new one instead. A privileged
-- change for Didi's review. No new table, column, role or grant: it only changes the model_eval
-- settings row in place, and the settings trigger records the change in settings_log.
--
-- Why: one run per case and model is a coin flip per case, since models are not deterministic.
-- D-531 (0040) moved Triage on four weeks of single runs. Three passes give that much evidence in
-- about a week and a half, and show which cases a model gets right only sometimes.
--
-- What it changes, in one do block: model_eval gains "passesPerWeek": 3, only while the setting
-- has no passesPerWeek field, so an operator's own value is never replaced. The runner reads a
-- missing field as 1 (src/core/model-eval.ts), so this can run before or after the code that reads
-- it deploys. A setting that is not an object is left as it is with a NOTICE. So running this
-- again changes nothing.
--
-- Cost: about 0.30 USD a pass for the three open models on DeepInfra Flex, so about 0.90 USD a
-- week. Claude's baseline runs only in the month's first pass, about 2 USD a month. The weekly cap
-- of 10 USD (D-204) holds across the week's passes and is not changed.
do $$
declare
  setting jsonb;
begin
  select value into setting from factory.settings where key = 'model_eval';
  if setting is null then
    raise notice '0042 changed nothing: there is no model_eval setting';
  elsif jsonb_typeof(setting) <> 'object' then
    raise notice '0042 left model_eval as it is: it is not an object';
  elsif not setting ? 'passesPerWeek' then
    update factory.settings
      set value = setting || '{"passesPerWeek": 3}'::jsonb,
          updated_by = 'migration',
          updated_at = now()
      where key = 'model_eval';
  end if;
end
$$;

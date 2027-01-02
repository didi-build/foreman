-- 0073: The weekly model test runs without Claude's monthly baseline (D-685). Never edit an earlier
-- migration; add a new one instead. A privileged change for Didi's review. No new table, column,
-- role or grant, and no personal data: it only changes the row of one setting.
--
-- Why: Foreman's models run on DeepInfra and it keeps no Anthropic key. The month's first pass
-- would read one for the baseline, and a pass whose key cannot be read does not start at all.
--
-- What it changes: model_eval.baseline becomes an empty list and the key path for Anthropic goes,
-- only where both are still as 0027 set them. An operator's own value is left as it is, with a
-- NOTICE. Running this again changes nothing.
do $$
declare
  by_0027 constant jsonb := '[
    { "model": "claude-opus-5-5", "provider": "anthropic", "tier": "standard", "roles": ["qa"] },
    { "model": "claude-sonnet-5-5", "provider": "anthropic", "tier": "standard",
      "roles": ["triage", "council"] }
  ]';
  setting jsonb;
begin
  select value into setting from factory.settings where key = 'model_eval';
  if setting -> 'baseline' = by_0027
     and setting #>> '{keyPaths,anthropic}' = 'eval/models/anthropic' then
    update factory.settings
      set value = jsonb_set(setting, '{baseline}', '[]') #- '{keyPaths,anthropic}',
          updated_by = 'migration', updated_at = now()
      where key = 'model_eval';
  elsif setting -> 'baseline' is distinct from '[]'::jsonb then
    raise notice '0073 left model_eval.baseline as it is: it is not the list 0027 set';
  end if;
end
$$;

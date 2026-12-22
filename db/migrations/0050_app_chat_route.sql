-- 0050: The app's chat gets its model (ADR 0128, D-595): Claude Sonnet 5.5 at Anthropic's Standard
-- tier. Never edit an earlier migration; add a new one instead. A privileged change for Didi's
-- review. No new table, column, role or grant: it only adds the chat to two settings, and the
-- settings trigger records each change in settings_log.
--
-- Why: the app's service reads the chat's route from the same settings as an agent's run (ADR
-- 0114), so the model can be changed without a new build. Without an entry the chat keeps Didi's
-- message and says that there is no model.
--
-- What it changes, in one do block, only where the key is absent, so an operator's own value is
-- never replaced:
-- - model_routing_policy.taskTypes.chat becomes claude-sonnet-5-5 on anthropic at standard, with
--   onCapacity wait. The policy's version changes only when the entry was added: 0045's
--   2026-12-15.1 becomes 2026-12-22.1, and any other version gets "+d595".
-- - model_output_token_needs.chat becomes 8000. One turn is a short message with a form, or a plan
--   of at most a page, and the model's thinking counts too. The map is replaced whole, with every
--   other key kept.
-- So running this again changes nothing.
--
-- The hard rules (ADR 0114): the catalog prices the model at Standard since 0005 and 0025, and
-- Anthropic is an approved provider for all data. The key is the chat's own, a Secret in the
-- cluster (docs/runbooks/first-hosting.md step 22). It is not in any setting.
do $$
declare
  policy jsonb;
  needs jsonb;
begin
  select value into policy from factory.settings where key = 'model_routing_policy';
  if jsonb_typeof(policy -> 'taskTypes') = 'object' and not (policy -> 'taskTypes' ? 'chat') then
    policy := jsonb_set(policy, '{taskTypes,chat}', jsonb_build_object(
      'candidates',
      jsonb_build_array(jsonb_build_object(
        'provider', 'anthropic', 'model', 'claude-sonnet-5-5', 'tier', 'standard')),
      'onCapacity', 'wait'));
    policy := jsonb_set(policy, '{version}', to_jsonb(
      case when policy ->> 'version' = '2026-12-15.1' then '2026-12-22.1'
           else coalesce(policy ->> 'version', '') || '+d595' end));
    update factory.settings
      set value = policy, updated_by = 'migration', updated_at = now()
      where key = 'model_routing_policy';
  end if;

  select value into needs from factory.settings where key = 'model_output_token_needs';
  if jsonb_typeof(needs) = 'object' and not (needs ? 'chat') then
    update factory.settings
      set value = needs || jsonb_build_object('chat', 8000),
          updated_by = 'migration', updated_at = now()
      where key = 'model_output_token_needs';
  end if;
end
$$;

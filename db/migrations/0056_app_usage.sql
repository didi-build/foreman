-- 0056: what the models used, for the app's Insights (ADR 0132, D-614, D-615). Never edit an earlier
-- migration; add a new one instead. A privileged change for Didi's review. No new table.
--
-- Token counts of the runs, and the weekly model test's counts and cost. Not the test's cases,
-- answers or verdicts.
grant select (tokens) on factory.runs to factory_app;
create policy app_read on factory.model_eval_results for select to factory_app using (true);
grant select (model, turns, tokens, cost_usd, recorded_at)
  on factory.model_eval_results to factory_app;

-- 0056: what the models and Windmill used, for the app's Insights (ADR 0132, D-614, D-615). Never
-- edit an earlier migration; add a new one instead. A privileged change for Didi's review.
--
-- Windmill's own count of the month's executions, each time the reconcile pass reads it (D-167).
-- One number and its time. Windmill keeps no history of it, so the days before this table are not
-- known. Its month is a UTC month.
create table factory.windmill_usage (
  id uuid primary key,
  read_at timestamptz not null,
  month_executions integer not null check (month_executions >= 0)
);
create index windmill_usage_read on factory.windmill_usage (read_at desc);

create trigger append_only_row before update or delete on factory.windmill_usage
  for each row execute function factory.forbid_change();
create trigger append_only_truncate before truncate on factory.windmill_usage
  for each statement execute function factory.forbid_change();

alter table factory.windmill_usage enable row level security;
create policy runner_all on factory.windmill_usage for all to factory_runner
  using (true) with check (true);
create policy app_read on factory.windmill_usage for select to factory_app using (true);
grant select, insert on factory.windmill_usage to factory_runner;
grant select on factory.windmill_usage to factory_app;

-- What each model used: token counts of the runs, and the weekly model test's counts and cost. Not
-- the test's cases, answers or verdicts.
grant select (tokens) on factory.runs to factory_app;
create policy app_read on factory.model_eval_results for select to factory_app using (true);
grant select (model, turns, tokens, cost_usd, recorded_at)
  on factory.model_eval_results to factory_app;

-- 0057: what Team Insights and the daily report's waiting time need (ADR 0132, D-618).
--
-- daily_checks: how many of the requests waiting for Didi hold work up, and how long the oldest has
-- waited. Null on the rows saved before this, which did not count them.
alter table factory.daily_checks
  add column blocking_for_didi integer
    check (blocking_for_didi between 0 and waiting_for_didi),
  add column longest_wait_minutes integer check (longest_wait_minutes >= 0);

-- The weekly model test's score per model. Still no case, answer or verdict. `case_set` is there so
-- the app leaves the holdout out (D-554).
grant select (outcome, baseline, case_set) on factory.model_eval_results to factory_app;

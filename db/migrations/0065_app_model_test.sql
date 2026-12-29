-- 0065: which job each weekly model test result was for, and which week, so the app can show which
-- model does each job best over the weeks (ADR 0132, D-656). Never edit an earlier migration; add a
-- new one instead. A privileged change for Didi's review. No new table and no personal data. Still
-- no case, answer or verdict, and the app leaves the holdout out (D-554).
grant select (job_id, role) on factory.model_eval_results to factory_app;
create policy app_read on factory.model_eval_jobs for select to factory_app using (true);
grant select (id, week_start) on factory.model_eval_jobs to factory_app;

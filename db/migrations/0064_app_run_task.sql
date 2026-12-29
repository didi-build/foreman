-- 0064: which task a run did, so the app can show Platform's work as Platform's and not as the
-- Developer's (ADR 0138, D-653). Never edit an earlier migration; add a new one instead. A
-- privileged change for Didi's review. No new table and no personal data.
grant select (task_type) on factory.runs to factory_app;

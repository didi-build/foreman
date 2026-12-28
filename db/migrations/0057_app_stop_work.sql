-- 0057: an answer from Foreman's app can stop the work a request is about, and the app reads what a
-- request is about (ADR 0133, D-618, D-619). Never edit an earlier migration; add a new one instead.
-- A privileged change for Didi's review. No new table.
--
-- `stop` is not an answer to the request: the runner records it as Didi's cancel of the work.
alter table factory.app_answers drop constraint app_answers_choice_check;
alter table factory.app_answers add constraint app_answers_choice_check
  check (choice in ('approve', 'changes_requested', 'reject', 'stop'));

-- The topic of Didi's open requests names the subject, for example a plan or a held item.
grant select (topic_key) on factory.gate_requests to factory_app;

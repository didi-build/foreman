-- 0043: which set each weekly model test result's case was in, open or holdout (D-554, ADR 0117
-- amendment of 2026-12-12). Never edit an earlier migration; add a new one instead. A privileged
-- change for Didi's review: one column with a default and a check on factory.model_eval_results,
-- and nothing else. No new table, role, grant, policy or setting: the runner's table grant
-- (select, insert) covers the column.
--
-- Why. The weekly cases split into an open set, which bot files and checks may be tuned against,
-- and a holdout read only for decisions. The daily line shows the holdout as totals only, and a
-- decision cites both sets (D-555), so each row records the set its case was in when it ran. A
-- case moved later from holdout to open then leaves earlier weeks as they were.
--
-- Every row written before this migration ran an open case: the twelve v1 cases are open, and no
-- holdout case existed. So the column defaults to 'open', which also fills those rows. A test
-- image from before D-554 gives no set, and the runner records 'open' for it
-- (src/core/model-eval-result.ts). No model text, no personal data. The table stays append-only:
-- adding a column with a default updates no row through the table's triggers.
alter table factory.model_eval_results
  add column case_set text not null default 'open'
    check (case_set in ('open', 'holdout'));

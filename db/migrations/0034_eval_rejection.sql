-- 0034: why a Council discussion was rejected, on each weekly model test result (D-494). Never
-- edit an earlier migration; add a new one instead. A privileged change for Didi's review: one
-- nullable column and two checks on factory.model_eval_results, and nothing else. No new table,
-- role, grant, policy or setting: the runner's table grant (select, insert) covers the column.
--
-- Why. Since ADR 0119 slice 6e a Council case runs as one discussion, and a run whose discussion
-- the runner's check refuses, or which ended before the chair's answer, scores
-- `discussion_rejected`. That one code hides which rule failed, so the first week's five such
-- runs could not be told apart. The weekly test job now gives the reason as a fixed code
-- (src/eval/scoring.ts `DISCUSSION_REJECTIONS`): one of the check's thirteen refusal codes
-- (src/core/council-discussion.ts `DISCUSSION_REFUSALS`), `unusable_view` or
-- `too_many_refused_pull_ins`. The runner checks it against that list
-- (src/core/model-eval-result.ts `EVAL_REJECTIONS`) before it writes the row.
--
-- The column takes a fixed code in the reason column's own form, and only on a
-- `discussion_rejected` row. It stays null on every other row, on the rows written before this
-- migration, and on the rows of a test image from before D-494, which gives none. No model text,
-- no personal data. The table stays append-only: adding a column updates no row.
alter table factory.model_eval_results
  add column rejection text check (rejection ~ '^[a-z_]{1,40}$'),
  add constraint model_eval_results_rejection_reason
    check (rejection is null or reason = 'discussion_rejected');

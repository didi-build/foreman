# 0132. Show what the models and Windmill use, as graphs in Insights

- **Status:** proposed on 2026-12-28 (D-614, D-615). Didi picked the look. Merging its pull request accepts how the numbers get there.
- **Date:** 2026-12-28
- **Related:** D-167, D-184, D-430, D-453, D-528, D-583, D-609, [ADR 0117](./0117-weekly-model-test-set.md), [ADR 0126](./0126-app-server.md), [ADR 0128](./0128-live-planning.md)

## Context

Didi asked for DeepInfra's numbers in the app (total spending, spending and requests per model, tokens) and for Windmill's executions, as graphs, because they feed Didi's decisions. The app showed $1.35 for a week in which DeepInfra showed about $3.50.

What is known:

- The app adds up the agents' runs and the chat. The weekly model test keeps its own cost in `model_eval_results`, and the app did not read it.
- Foreman records the model, cost, requests and tokens of each run, chat call and test case.
- DeepInfra's API gives cost and units per model for a period (`GET /payment/usage`). The key needs the scope `billing:read`, which no key of Foreman's has. Its published description lists no request counts.
- Windmill gives one number: the month's executions so far. The reconcile pass reads it every two hours for the alert (D-167) and keeps nothing.

## Decision

1. **Graphs first (D-614).** Insights opens with four cards: spending by day and model, requests by day, tokens, and Windmill executions by day. The costs by persona and project and the daily report stay below them.
2. **The model numbers start from Foreman's own records (D-615).** They cover thirty days, by Toronto day and model, from three sources: the runs, the chat and the weekly model test. They need no new credential, and requests per model exist nowhere else. The page says that they are Foreman's count and not the bill.
3. **The runner saves each reading of Windmill's count (D-615).** One row in `factory.windmill_usage` for each reconcile pass. A day's use is the difference between the last readings of two days. The month's cost follows D-453: 10 USD for each started 10,000.
4. **What DeepInfra bills is the next slice.** It shows DeepInfra's own total next to Foreman's, so a gap is visible. It needs a key that may read billing, which is a new credential for Didi to approve, and it is built against a real answer.

## Constraints

- The app's role reads counts and costs only. It cannot read the model test's cases, answers or verdicts.
- A failed save of Windmill's count is reported and never stops the reconcile pass.
- An app that is older or newer than the service still works. The new field is only added, and the app hides the graphs when it is missing.
- No secret and no new address in this slice.

## Rejected

- **Reading Windmill's list of jobs to rebuild the past days.** It needs a wider token, and adding up job times came out 2 percent below Windmill's own count.
- **The app's service asking Windmill itself.** The right to read the count cannot be limited to it, and the runner already has it.
- **Reading DeepInfra's billing with the chat's key.** That key would then do more than its job.

## What this gives up

- Windmill's daily bars start on the day this is live. The month's total is right at once.
- Until the next slice, spending outside Foreman's records, such as trying a model by hand, is not shown.

## How success is judged

- The weekly model test's spending shows in the app.
- Windmill's total in the app matches the one in Windmill's settings, as of the last pass.
- A test connects as `factory_app` and shows that it cannot read a test case or write a count.

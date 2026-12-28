# 0132. Show what the models use, as graphs in Insights

- **Status:** accepted on 2026-12-28 (D-614, D-615). Didi picked the look and approved the merge.
- **Date:** 2026-12-28
- **Related:** D-184, D-430, D-453, D-583, D-609, [ADR 0117](./0117-weekly-model-test-set.md), [ADR 0126](./0126-app-server.md), [ADR 0128](./0128-live-planning.md)

## Context

Didi asked for DeepInfra's numbers in the app (total spending, spending and requests per model, tokens) as graphs, because they feed Didi's decisions. The app showed $1.35 for a week in which DeepInfra showed about $3.50.

What is known:

- The app adds up the agents' runs and the chat. The weekly model test keeps its own cost in `model_eval_results`, and the app did not read it.
- Foreman records the model, cost, requests and tokens of each run, chat call and test case.
- DeepInfra's API gives cost and units per model for a period (`GET /payment/usage`). The key needs the scope `billing:read`, which no key of Foreman's has. Its published description lists no request counts.

## Decision

1. **Graphs first (D-614).** Insights opens with three cards: spending by day and model, requests by day, and tokens. The costs by persona and project and the daily report stay below them.
2. **The numbers start from Foreman's own records (D-615).** They cover thirty days, by Toronto day and model, from three sources: the runs, the chat and the weekly model test. They need no new credential. The page says that they are Foreman's count and not the bill.
3. **What DeepInfra bills is a later slice.** It shows DeepInfra's own total next to Foreman's, so a gap is visible. It needs a key that may read billing, which is a new credential for Didi to approve, and it is built against a real answer.
4. **No Windmill numbers (D-614).** Didi first asked for its executions, then dropped them because Foreman will soon host Windmill itself. The alert on the month's count (D-167) stays.

## Constraints

- The app's role reads counts and costs only. It cannot read the model test's cases, answers or verdicts.
- An app that is older or newer than the service still works. The new field is only added, and the app hides the graphs when it is missing.
- No secret, no new table and no new address in this slice.

## Rejected

- **Reading DeepInfra's billing with the chat's key.** That key would then do more than its job.

## What this gives up

- Until the later slice, spending outside Foreman's records, such as trying a model by hand, is not shown.

## Next

Didi wants an overview of costs across everything, with a deeper page for each part, such as DigitalOcean and DeepInfra. It gets its own decision.

## How success is judged

- The weekly model test's spending shows in the app.
- A test connects as `factory_app` and shows that it cannot read a test case.

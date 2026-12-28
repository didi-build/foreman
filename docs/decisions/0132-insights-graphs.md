# 0132. Show what the models use, as graphs in Insights

- **Status:** accepted on 2026-12-28 (D-614 to D-618). Didi picked the look and approved the merge.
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

## Added on 2026-12-28: an overview of all costs (D-616)

Didi wants to see costs across everything first, with a deeper page behind each part. Didi approved a drawing of it.

1. **Insights opens with the overview.** It shows thirty days of cost by day, in total and for each part: DigitalOcean, the models, and Supabase. The model graphs move to a page of their own behind "Models".
2. **Hosting starts from list prices.** The service sends the fixed amounts of [the cost sheet](../costs.md) as `usage.bills`, and the app spreads them evenly over the days and says that they are estimates. A test keeps them equal to the sheet.
3. **DigitalOcean's page is the next slice.** It shows the real bill, memory and idle time. It needs a read-only token, which is a new credential for Didi to approve.
4. **Windmill's bill is not counted**, for the reason in decision 4, and the page says so.

## Added on 2026-12-28: Team Insights and Didi's waiting time (D-618)

Didi wants to know whether the team is set up correctly and as efficiently as it can be, and how much of a bottleneck Didi is. Didi approved a drawing of both.

1. **Team Insights is a page of its own.** It shows, over twelve weeks: how often Quality passed work or sent it back, how many runs of each persona finished on each model, and the cost per persona. It also shows the latest weekly model test. The service sends counts, and the app words the answer from them.
2. **The page says what the numbers cannot tell.** Models had different work in real runs, so only the weekly test compares them fairly, and it has no Developer or Designer cases yet. The holdout is left out of the test's numbers (D-554).
3. **The daily report shows how long work waits for Didi:** how many requests hold work up, and the longest wait. The daily check saves both with its other numbers, in two new columns that older rows leave empty.
4. **"Team costs" goes away.** By day, it repeated the models' spending. By project, it moves next to the overview of costs.

## How success is judged

- The weekly model test's spending shows in the app.
- A test connects as `factory_app` and shows that it cannot read a test case.

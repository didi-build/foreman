# 0132. Show what the models use, as graphs in Insights

- **Status:** accepted on 2026-12-28 (D-614 to D-616, D-618, D-622 to D-624, D-639, D-646, D-649, D-650). Didi picked the look and approved the merge.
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

**Corrected on 2026-12-28 (D-624).** The first amounts were planned ones. Supabase is on its free plan and the backup storage was never made, so both count as 0, and Cloudflare's $5 a month was missing. Didi: "im on supabase free plan. i also pay 5$ a month for cloudflare too". The overview now shows DigitalOcean at $48 and Cloudflare at $5.

## Added on 2026-12-28: DeepInfra's own bill (D-623)

Didi saw that the app counted about 10,000 requests where DeepInfra showed 12,000. Foreman's records miss model tryouts outside Foreman, and runs that were cut off. Didi gave the `foreman-agents` key the scope `billing:read`.

1. **The models' numbers come from DeepInfra's bill for each finished day.** For its models the bill replaces Foreman's count on that day. Today keeps Foreman's count until tomorrow's reading. The few runs on Claude are not on that bill and keep Foreman's count.
2. **The daily check reads the bill** (`src/core/model-bills.ts`) and stores a row per day in `model_bill_days`, about a month back the first time. DeepInfra gives a day's detail for only about a month, so the stored days are the lasting copy. A bill that cannot be read never costs Didi the check; its result says why.
3. **Costs by project and persona stay Foreman's count.** The bill does not say which project a call was for. A run that is cut off now records its use (D-622).
4. **The key stays with the runner.** The app's service gets no new credential, only the stored numbers.

## Added on 2026-12-28: the servers behind DigitalOcean's bill (D-639)

Didi: "there is no way to dig into DO's costs. like what are the 2 servers? what are the specs and what is running on each".

1. **"DigitalOcean" opens a page of its own.** For each server it shows the price, the cores, memory, disk and region, and what runs there. The service sends this as `usage.servers` (`src/core/app-servers.ts`).
2. **It comes from the repository's own setup, not from DigitalOcean.** It needs no credential. A test keeps it equal to `infra/` and to the cost sheet, so a server or service that is added there cannot be missing here.
3. **The real bill, memory and idle time are still the next slice.** They need the read-only token.

## Added on 2026-12-28: everything opens in place (D-646)

Didi: "id like all these cards to expand in place", with a carousel of graphs under each, and "Costs by project should be toggle filters under "models"".

1. **The Insights page has no pages behind it any more.** Models, DigitalOcean, Team Insights and the daily report open where they are. This replaces the pages of their own in the parts above.
2. **The service also sends each project's use** as `usage.byProject`: a row per day, model and project, for the last 30 days, without a project for the main chat. The app's project filters add it up.
3. **It is always Foreman's own count,** also on days that DeepInfra has billed, because the bill names no project. So a filtered graph can show less than the whole. The weekly model test belongs to no project and is left out.
4. **The service sends 45 daily reports instead of 20,** so that the lines over time can cover a month.

## Added on 2026-12-28: DigitalOcean's real bill, memory and idle time (D-649)

Didi created a token for DigitalOcean that can only read the bill, the servers and their use.

1. **DigitalOcean's cost comes from its own bill,** tax included. Each day costs its month's bill, spread over the days the bill covers. A day no bill covers costs its share of the list price.
2. **The daily check reads it** (`src/core/hosting.ts`, `src/adapters/hosting/digitalocean.ts`) and stores a row per month in `hosting_bills`. It also stores how much memory each server used, and the share of the time its processor was idle, for every three hours, in `server_use_days`. DigitalOcean forgets those after about two weeks.
3. **The numbers are from the last morning,** not live. Reading them more often would cost Windmill runs and tells Didi little more.
4. **The token stays with the runner,** at `f/foreman/digitalocean/read` in Windmill. The app's service gets only the stored numbers. When it cannot be read, the daily check still comes, and its result says why in `hostingError`. It expires on 2027-03-28.
5. **A replaced server leaves no gap (D-650).** DigitalOcean replaces the cluster's servers in its weekly maintenance, under new ids, and lists the old ones no more. It still answers for an old id, for about two weeks. So each stored day keeps the ids it was read from (`hosts`, migration 0063), and the next daily check reads the old server's last hours too. The first reading, on 2026-12-29, went back as far as DigitalOcean does and included the two servers that were replaced on 2026-12-27.

## Added on 2026-12-29: the weekly model test, job by job (D-656)

Didi wants the results of the weekly model tests in Insights, and picked "Which model for which job" from three drawings.

1. **The service sends each tested week,** at most twelve: for each job (reviewing, planning, the Council) and model, how many answers were right, of how many, and the cost. A week without results between two others is sent empty, so a line over the weeks shows a gap.
2. **It also sends the model each job uses now,** from the routing policy. That makes a better one visible. Nothing switches by itself: a model is still changed as ADR 0117 says.
3. **Claude's monthly baseline is sent too, marked as such.** It is there to compare with.
4. **The holdout is still never sent** (D-554), and no case, answer or verdict is.
5. **The older `team.modelTest` stays** for app versions that do not know the new numbers.

## Added on 2026-12-31: Didi changes a job's model in Insights (D-667)

Didi: "it would also be good if I can do that through the app on the insights page", about moving jobs to a cheaper model.

1. **The model test card is where a job's model changes.** That is where the reason for a change shows. It covers reviewing, planning and the Council. The chat, the Developer and the Designer are not in the weekly test, so a change there would be a guess, and it stays a migration.
2. **A job may use the models that the weekly test tests for it** and that a run could start on: priced, from an approved provider, with room for the job's output, and for QA not of the builders' family (D-158). The service sends these as `team.modelChoices`.
3. **The database decides, not the service.** `factory.app_model_choices()` lists them and `factory.app_use_model(job, model)` changes one route to one of them (migration 0069). The app's role still cannot write the settings. So a stolen session or a fault in the service can only pick among tested models. The runner checks the same hard rules again for every run.
4. **The service level of the job stays,** because Triage is at Standard for a reason (D-566). Each change gives the policy a version of its own, which every run records, and the settings log names `didi:app`.
5. **It holds from the job's next run on.** A run that is going keeps its model.
6. **Didi's tap is the decision.** The card shows the open cases of the job. The holdout stays out of the app (D-554) and is in the daily check, so a change made there does not cite it as D-555 asks of a migration. The way back is one tap.
7. **A later migration must leave Didi's choice alone:** it moves an entry only when that is still the one it expects, as those before it do.

## How success is judged

- The weekly model test's spending shows in the app.
- A test connects as `factory_app` and shows that it cannot read a test case.

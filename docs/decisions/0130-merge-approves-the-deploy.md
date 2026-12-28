# 0130. Didi's merge approves the deploy

- **Status:** proposed on 2026-12-28 (D-604 to D-606), accepted the same day when Didi had pull request 413 merged. Points 2, 3 and 5 changed by D-607 and D-608, proposed on 2026-12-28; merging their pull request accepts them.
- **Date:** 2026-12-28
- **Related:** D-007, D-149, D-339, D-340, D-344, D-362, D-371, D-444, D-449, O-105, O-115, O-123, P-09, [ADR 0110](./0110-infrastructure-as-code.md), [ADR 0118](./0118-one-approval-projects.md)

## Context

Every change to Foreman took two approvals from Didi: the merge, then a second one on GitHub for each deploy it started (Database migrations, Windmill deploy, Platform). The second one held the work up. Migrations merged on 2026-12-22 went live on 2026-12-26, and newer runs queued behind older ones that still waited.

Didi, 2026-12-28: "I think the bottle neck right now is me having to approve each deploy after a merge. could we update this requirement so that a bit can do it for me? aka foreman runner does it for me".

Every pull request merged into this repository so far was merged by Didi. The runner has merged none.

## Decision

1. **The merge is the approval (D-604).** When Didi merges, the migrations, the Windmill deploy and the Platform apply run without a second approval. The same holds when Didi starts one of them by hand.
2. **Only Didi's merge counts.** Each job checks who started the run (`github.actor`). For a run anyone else started, such as the runner, the migrations, the Windmill deploy, the Secrets and the token are skipped, and the Platform and infrastructure applies stop with an error (`.github/scripts/apply-allowed.sh`). So the runner still deploys nothing to production on its own (D-149).
3. **The same holds for the infrastructure, the cluster's Secrets and the runner's token (D-607, replaces D-605).** `tofu-apply` runs on Didi's merge. `cluster-secrets` and `runner-token` run when Didi starts them by hand. No GitHub environment has a reviewer any more.
4. **Deploys wait for the migrations (D-606).** Didi used to approve the migrations first. Now `.github/scripts/migrations-applied.sh` waits for the newest migrations run on main, for up to 10 minutes. If that run failed, was cancelled or was skipped, nothing is deployed.
5. **A plan that deletes or replaces infrastructure stops (D-608).** Nothing is applied and the run is red. To apply it, Didi starts Infra apply by hand with "Also apply a plan that deletes or replaces something" ticked.

Didi, 2026-12-28, on the first version, which kept the approval for these: "why does infra and platform still need me? Id like foreman to be in charge of all".

## How

- `database`, `windmill`, `infra` and `platform` lose their required reviewer. Didi did this in the repository's settings on 2026-12-28. Each must keep accepting main only, which is what keeps its secrets from other branches. Their secrets stay where they are.
- The checks are in the workflows, under `.github/`, a privileged path, so an agent cannot change them without Didi's merge (D-344).
- The jobs that wait for the migrations also get `actions: read`, to read that run.

## Constraints

- No new credential, and no secret moves (D-339, D-344).
- The runner gets no way to deploy to production (AGENTS.md section 5).
- The job names stay as they are: the daily check reads them (O-158, O-166).

## Rejected

- **The runner approves the deploys.** GitHub takes only people and teams as required reviewers, so the runner would need a token that acts as Didi, or a custom protection rule with a new service behind it. Both give the runner power over production (AGENTS.md section 5), and an approval that always says yes checks nothing.
- **No approval for any run on main.** A merge by the runner would then put its own code live with nobody having looked.

## What this gives up

- Nobody reads the Platform or infrastructure plan between the merge and the apply. So a DNS change, or a new resource that costs money, goes live with the merge. The plan is still in the run's summary.
- A bad migration reaches the database right after the merge. Each migration still runs in its own transaction, and the run stops at the first failure.
- Anyone who can merge as Didi can deploy. Agents that work with Didi's GitHub account merge a pull request only when Didi asked for that merge.

## How success is judged

- After Didi merges a change to the flows, it is live in Windmill with no other step.
- A merge with a migration applies it before the Platform and Windmill deploys go on.
- An infrastructure change that deletes nothing goes live on Didi's merge, and one that deletes stops.
- No run waits for an approval on GitHub.

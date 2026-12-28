# 0130. Didi's merge approves the deploy

- **Status:** proposed on 2026-12-28 (D-604 to D-606). Didi asked for the change; merging its pull request accepts how it is done.
- **Date:** 2026-12-28
- **Related:** D-007, D-149, D-339, D-340, D-344, D-362, D-371, D-444, D-449, O-105, O-115, O-123, P-09, [ADR 0110](./0110-infrastructure-as-code.md), [ADR 0118](./0118-one-approval-projects.md)

## Context

Every change to Foreman took two approvals from Didi: the merge, then a second one on GitHub for each deploy it started (Database migrations, Windmill deploy, Platform). The second one held the work up. Migrations merged on 2026-12-22 went live on 2026-12-26, and newer runs queued behind older ones that still waited.

Didi, 2026-12-28: "I think the bottle neck right now is me having to approve each deploy after a merge. could we update this requirement so that a bit can do it for me? aka foreman runner does it for me".

Every pull request merged into this repository so far was merged by Didi. The runner has merged none.

## Decision

1. **The merge is the approval (D-604).** When Didi merges, the migrations, the Windmill deploy and the Platform apply run without a second approval. The same holds when Didi starts one of them by hand.
2. **Only Didi's merge counts.** Each job checks who started the run (`github.actor`). For a run anyone else started, such as the runner, the migrations and the Windmill deploy are skipped, and the Platform apply waits for Didi in the environment `platform`. So the runner still deploys nothing to production on its own (D-149).
3. **Some jobs still wait for Didi (D-605).** The infrastructure apply (`tofu-apply`), because it can delete things, change DNS and cost money, and it runs rarely. The cluster's Secrets and the runner's token (`cluster-secrets`, `runner-token`), because they handle credentials, and Didi starts them by hand.
4. **Deploys wait for the migrations (D-606).** Didi used to approve the migrations first. Now `.github/scripts/migrations-applied.sh` waits for the newest migrations run on main, for up to 10 minutes. If that run failed, was cancelled or was skipped, nothing is deployed.

## How

- `database` and `windmill` lose their required reviewer. Didi does this in the repository's settings. Their secrets stay where they are.
- The Platform apply uses the existing environment `platform-add-project` for a run Didi started. It has no reviewer and already holds the one secret the job needs (D-444). `platform` keeps its reviewer.
- The jobs that wait for the migrations also get `actions: read`, to read that run.

## Constraints

- No new credential, and no secret moves (D-339, D-344).
- The runner gets no way to deploy to production (AGENTS.md section 5).
- The job names stay as they are: the daily check reads them (O-158, O-166).

## Rejected

- **The runner approves the deploys.** GitHub takes only people and teams as required reviewers, so the runner would need a token that acts as Didi, or a custom protection rule with a new service behind it. Both give the runner power over production (AGENTS.md section 5), and an approval that always says yes checks nothing.
- **No approval for any run on main.** A merge by the runner would then put its own code live with nobody having looked.

## What this gives up

- Nobody reads the Platform plan between the merge and the apply. The plan is still in the run's summary.
- A bad migration reaches the database right after the merge. Each migration still runs in its own transaction, and the run stops at the first failure.
- Anyone who can merge as Didi can deploy. Agents that work with Didi's GitHub account merge a pull request only when Didi asked for that merge.

## How success is judged

- After Didi merges a change to the flows, it is live in Windmill with no other step.
- A merge with a migration applies it before the Platform and Windmill deploys go on.
- `tofu-apply`, `cluster-secrets` and `runner-token` still wait for Didi.

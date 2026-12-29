# 0138. Platform, the persona for servers and deploys

- **Status:** accepted by Didi on 2026-12-29 (D-652, D-654, D-655). How it is built (D-653) and the persona's wording are the implementing agent's.
- **Date:** 2026-12-29
- **Related:** D-456, D-458, D-463, D-487, D-604, D-608, N-115, [ADR 0114](./0114-model-evaluation-routing-and-tiers.md), [ADR 0119](./0119-personas-and-tasks.md), [ADR 0130](./0130-merge-approves-the-deploy.md)

## Summary for Didi

- The team has a fifth persona, Platform. It owns the servers, the databases and the deploys.
- It gives its view when a plan touches them, builds that work in place of the Developer, and looks after what is live.
- Quality still reviews its work, and your merge still approves every deploy. Platform gets no access to the servers.

## Context

ADR 0119 planned a "Platform engineer" for later and kept `developer:infra` for it. Three things were missing:

- Every item was built as `developer:code`, infrastructure too, because nothing chose another task type (ADR 0114 section 1).
- Nobody spoke for hosting when a plan was made.
- A deploy passes although a new version did not start (N-115). The Platform workflow checks access, the network and the node pools, and not whether Foreman's own services came up.

## Decision

1. **Platform is a persona (D-652)** in `contracts/personas/platform.yaml`, with the same parts as the others.
2. **It builds infrastructure items (D-653).** An item on the `infra` track gets the task type `developer:infra`, and that task runs as Platform, who also holds the Developer's craft standards. The runner still checks the track against the item's paths (D-264). The role stays `developer`: the same GitHub App, tools, limits and model route.
   - The app shows this work as Platform's. The store sends `developer:infra` in place of the role, and `src/core/app-personas.ts` maps it. The app's database role may read that one more column of a run, `task_type` (migration 0064).
3. **It speaks in planning (D-654).** In a thread, Product brings it in when servers, databases, deploys or the cost of hosting change. In the Council it is the builder of an infrastructure item, and it joins a plan whose paths are infrastructure.
4. **It looks after what is live (D-655).** After an apply, plain code waits for each service to come up. When one does not, the job fails with the service's name, and Foreman starts an item for Platform.
   - The check leaves the name and Kubernetes' reason as an annotation on the job. The reconcile pass reads it with the runner App's read tokens, files one idea, and the Council plans it with Platform in the discussion (`src/core/deploy-check.ts`). The pass runs every two hours, so that is the longest it takes to start.

## Constraints

- Platform holds no credential for the cluster, the hosting provider or production. It changes files. Didi's merge applies them (ADR 0130), and a plan that deletes something still waits for Didi (D-608).
- Plumbing stays plain code. No model runs for a deploy that works, so this adds no standing cost.
- Quality reviews Platform's work with an independent model, as before.

## Order

| Slice | What                                                                        | Why in this order                                                                |
| ----- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 1     | The persona, `developer:infra`, the app's threads, and who the app shows    | The runner has to accept Platform in a discussion before an image can pull it in |
| 2     | Pin the images built from slice 1                                           | Images from before it refuse a cast with Platform in it                          |
| 3     | Platform in the Council's casts                                             | Needs slice 2                                                                    |
| 4     | The check after each deploy (N-115), then an item for Platform on a failure | The check is useful alone, and the item needs it                                 |

## Rejected

- **A role of its own.** It needs a GitHub App, a bot file, routes, and states of its own, for the same rights the Developer has.
- **Platform reviews every plan.** Most plans do not touch hosting, and each view costs a model call.
- **Platform applies its own changes.** Production credentials never go to an agent (AGENTS.md section 5).

## How success is judged

- An item on the infrastructure track runs as `developer:infra` with Platform's instructions, and the app shows Platform as its builder.
- A code or docs item runs as it did before.
- A deploy whose new version does not start is red and names the service.

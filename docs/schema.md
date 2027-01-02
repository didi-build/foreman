# State store schema: column-level proposal

Status: superseded for columns and constraints by [ADR 0104](./decisions/0104-state-store-schema.md) and `db/migrations/0001_factory_schema.sql`, which are now the source of truth (2026-10-29). Kept as the original proposal. The nine-table shape is in `docs/spec.md` (State store schema). This document adds columns, constraints and two small tables the contracts need. It is not SQL and not a migration.

How it is used: the implementing agent turns this into an ADR and a migration in milestone 1 (task M1.1). A migration is applied only after Didi reviews the ADR (review point in `docs/build-plan.md`).

Platform: managed Postgres. Types below are logical. Use `uuid` primary keys, `timestamptz` for all times (UTC), `jsonb` for flexible payloads, and `text` with check constraints for enumerations (so the contracts can add values without a type migration).

## Additions to the nine tables

- `settings`: runner and policy settings that must be configurable without a deploy (kill switch, dry run, thresholds).
- `node_decisions`: a join table so a reversed decision can find the nodes that depended on it.
- `spec_versions`: which version of the spec and contracts the runner loaded.

These three are proposals that need Didi's confirmation with the rest of the schema.

## projects

| Column                 | Type        | Notes                                                         |
| ---------------------- | ----------- | ------------------------------------------------------------- |
| id                     | uuid pk     |                                                               |
| slug                   | text unique | Short name, for example `we-met`                              |
| name                   | text        |                                                               |
| repo                   | text        | `owner/name`                                                  |
| linear_project_id      | text null   |                                                               |
| gallery_path_override  | text null   | The standard path comes from Launchpad. Set only to override  |
| privileged_paths_extra | jsonb       | Additions to the Launchpad default list                       |
| prod_requires_approval | boolean     | Confirmed by a check, not assumed. Used by the merge guard    |
| staging_url            | text null   |                                                               |
| deploy_target          | text        | `cloudflare` or `cluster`, `cloudflare` by default (0028)     |
| object_storage         | boolean     | Whether the project has an R2 bucket, false by default (0044) |
| created_at             | timestamptz |                                                               |

Where each project's product runs, `deploy_target` (migration 0028, D-441, O-161), is the target the runner routes the project's deploy, setup and secrets to (ADR 0118 slice 9, O-166). The New project form records `cloudflare` for every project. Foreman's own row, on the `cluster` target, comes from migration 0031 (O-166): slug `foreman`, name `Foreman`, repo `didi-build/foreman`, no Linear project or gallery override, no extra privileged paths, `prod_requires_approval` true, no `staging_url` (Foreman has no staging, D-449), and a random id. The migration inserts it only while no row has the slug `foreman` and no other row names `didi-build/foreman`, and never changes a row it finds: one that differs gets a NOTICE naming what differs. No runner code updates a project row.

Whether a project has object storage, `object_storage` (migration 0044, ADR 0122, O-186), is the New project form's box: when true, the project's setup makes the R2 bucket `<slug>-staging` and every staging deploy binds it as `BUCKET`. Every row recorded before the migration is false. `project_secret_names.name` also refuses `BUCKET` from 0044 on, as the form does.

## nodes

| Column                 | Type        | Notes                                                                                                                                                    |
| ---------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id                     | uuid pk     |                                                                                                                                                          |
| project_id             | uuid fk     | Required on every node                                                                                                                                   |
| type                   | text        | `idea` or `work_item`                                                                                                                                    |
| track                  | text null   | `design`, `code`, `infra`, `docs`. Null for ideas                                                                                                        |
| state                  | text        | Current state name from the contracts. No constraint lists the states, so Cancelled (D-305, D-308) needed no migration                                   |
| substate               | text null   | For example `finishing_design`, `verifying_on_staging`. Needed because Linear shares statuses across substates                                           |
| owner_role             | text        | One owner role per state                                                                                                                                 |
| title                  | text        |                                                                                                                                                          |
| body                   | jsonb       | Description, acceptance criteria, links                                                                                                                  |
| hold                   | boolean     | A hold flag replaces hard-coded exclusions. Only the runner clears it, on Didi's Approve of the item's release request (`hold-release:<node id>`, D-269) |
| agent_ready            | boolean     | Only items marked agent-ready are dispatched                                                                                                             |
| stale                  | boolean     | Set when a decision the node depended on is reversed. A stale node is not dispatched (O-45). The Council's verdict on the reversal clears it (D-229)     |
| blocked_reason         | text null   | Required whenever the state is Blocked or an escalated state                                                                                             |
| state_since            | timestamptz | For stall detection                                                                                                                                      |
| linear_issue_id        | text null   |                                                                                                                                                          |
| linear_status_synced   | text null   | Last status the mirror wrote                                                                                                                             |
| version                | integer     | Optimistic lock. Starts at 0 and increments on every state change                                                                                        |
| created_at, updated_at | timestamptz |                                                                                                                                                          |

Index: (project_id, state), (state, state_since).

### Work item body

Decided in M3.2 (D-213); no earlier document gave `body` a shape. The dispatch reads these fields from a work item's `body` to build the run's input (`src/core/task-input.ts`). Each is optional, and other fields are kept and ignored.

| Field                | Type         | Notes                                                                                  |
| -------------------- | ------------ | -------------------------------------------------------------------------------------- |
| `description`        | text         | What the item is about                                                                 |
| `acceptanceCriteria` | list of text | What must be true when the item is done. An item without any still dispatches (D-213)  |
| `pathsInScope`       | list of text | The repository paths the work should stay within                                       |
| `checks`             | list of text | The repository checks that must pass before a push, for example `npm run check` (N-33) |

A field of the wrong type refuses the dispatch before anything is written, and the error names the field, never its value. A missing field is stated as missing in the input.

Triage fills these fields (M3.6, D-262). When the runner hands a checked Triage answer off, each work item it creates also carries `source` (`triage`), `ideaId` (the idea it was split from), `triageRunId` (the Triage run whose answer it came from) and `triageKey` (the item's key in that answer), and its `hold` column is the answer's hold flag (O-71 to O-74). An item made another way has the fields it was written with.

### Idea body from a run's finding

Decided with D-244 (O-65). When a Developer, Designer or QA run reports a bug outside its item, the runner creates an idea (`type` `idea`, `state` `submitted`, `owner_role` `runner`, no track) whose `title` is the finding's title (one line, at most 120 characters) and whose `body` is:

| Field         | Type   | Notes                                                                                       |
| ------------- | ------ | ------------------------------------------------------------------------------------------- |
| `source`      | text   | `run_finding`                                                                               |
| `description` | text   | What the run saw, at most 1,000 characters, credential values removed                       |
| `foundBy`     | object | `role` (`developer`, `designer` or `qa`), `nodeId` (the item the run worked on) and `runId` |

No column, kind or edge type was added. `foundBy.runId` is how the runner finds the ideas a run already made, so a run's findings become ideas once (`src/core/finding-ideas.ts`).

### Idea body from a deploy's check

Decided with D-655 (ADR 0138). When a service of Foreman's own did not start after a Platform apply, the reconcile pass creates an idea in the same way, whose `title` names the services and whose `body` is:

| Field         | Type   | Notes                                                                                         |
| ------------- | ------ | --------------------------------------------------------------------------------------------- |
| `source`      | text   | `deploy_check`                                                                                |
| `description` | text   | The runner's own words: the run, the commit, and each service with the reason Kubernetes gave |
| `services`    | list   | `name` and `reason` of each service                                                           |
| `foundBy`     | object | `workflow` (`platform`), `runId`, `runNumber` and `commitSha` of the GitHub run               |

A run gets one idea, and none while an earlier one about the same service is open (`src/core/deploy-check.ts`).

## edges

| Column     | Type        | Notes                                                                                                                                                                                   |
| ---------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id         | uuid pk     |                                                                                                                                                                                         |
| from_node  | uuid fk     |                                                                                                                                                                                         |
| to_node    | uuid fk     |                                                                                                                                                                                         |
| type       | text        | `blocks` (from blocks to), `split_into` (idea to work item), `design_for` (design item to developer item), `reworks` (rework item to the merged item it reworks, migration 0015, D-233) |
| created_at | timestamptz |                                                                                                                                                                                         |

Constraint: unique (from_node, to_node, type). No self edges. A blocks cycle is rejected by the library when an edge is added.

## transitions (append-only)

| Column                     | Type        | Notes                                                                   |
| -------------------------- | ----------- | ----------------------------------------------------------------------- |
| id                         | uuid pk     |                                                                         |
| node_id                    | uuid fk     |                                                                         |
| from_state, to_state       | text        |                                                                         |
| from_substate, to_substate | text null   |                                                                         |
| trigger_kind               | text        | `event`, `reconcile`, `bot_report`, `human`, `timeout`                  |
| trigger_ref                | text null   | Webhook delivery id, run id, gate request id                            |
| actor_kind                 | text        | `runner`, `bot`, `operator`, `council`                                  |
| actor_id                   | text        | Bot name or `didi`                                                      |
| guard_result               | jsonb       | List of checks, each with name, pass or fail, and the evidence ids used |
| evidence_ids               | uuid[]      |                                                                         |
| spec_version               | text        | The spec version the runner used                                        |
| mode                       | text        | `applied` or `dry_run`                                                  |
| reason                     | text null   |                                                                         |
| at                         | timestamptz |                                                                         |

Enforcement: no UPDATE or DELETE for any application role (revoke, or a trigger that raises). Index: (node_id, at).

Roles: only the runner (`factory_runner`) inserts them. The state API (`factory_api`) reads them since migration 0032 (D-470), for the item history route (ADR 0119 slice 3b), and writes none; its row policy shows every row, like its other read policies, and the API reads an item's moves only for an item of the caller's project. `factory_ingest` has no access.

## evidence (append-only)

| Column        | Type        | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id            | uuid pk     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| node_id       | uuid fk     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| kind          | text        | `ci_run`, `test_report`, `preview_check`, `staging_check`, `staging_deploy` and `staging_no_result` (migration 0011), `staging_deploy_failed` (migration 0012), `qa_verdict`, `visual_comparison`, `merge_check` (migration 0010), `merge_commit`, `spec_paths`, `dispatch_record`, `docs_note`, `screenshot`, `agent_report`, `failure_count` (migration 0013, M3.5), `scan_scope_update` and `scan_not_found` (migration 0018, D-301)                                                                                                      |
| ref           | text        | Url or external id                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| commit_sha    | text null   | The commit the evidence covers. Required for CI, preview, staging (check, deploy, failed deploy and no result: the merge commit they cover), QA verdict, visual comparison, merge check, `scan_scope_update` and `scan_not_found` (migration 0018). On a `docs_note` it is the commit the agent names, if any (D-236); the state API stores no agent commit on any other kind                                                                                                                                                                |
| payload       | jsonb       | For example verdict, findings, round number, pass or fail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| recorded_by   | text        | Actor id                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| recorded_at   | timestamptz |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| supersedes_id | uuid null   | A new record replaces an old one without editing it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ingest_key    | text null   | Unique. Only on `ci_run` and `merge_commit` (migration 0002, ADR 0113) and on `preview_check` (migration 0021, D-354, O-111), so webhooks and polling record a fact once, and on the runner's `staging_deploy`, `staging_check` and `staging_no_result` (migration 0011, M3.4) and `staging_deploy_failed` (migration 0012, D-225), so each staging fact is recorded once. The runner's merge uses the same key for its `merge_commit` (M3.3). The runner's `failure_count` carries one too (migration 0013), so each count is recorded once |

The runner writes `visual_comparison` (from a checked `qa:visual` answer, on the run's head commit, `ref` `runner:visual_comparison:run-<run id>`, none since D-550 removed the task type; or with `method` `pixel_exact`, from the screen lock's check of CI's `screens` bundle on a head, `ref` `runner:screen_lock:<head>`, naming no run, ADR 0120 slice 4, D-546) and an option's `screenshot` (on the commit the option was captured at, by option capture, O-88), or one per option, screen and render when the head's `screens` bundle holds the item's option screens, with the screen id, the render, the raster fingerprint the runner computed and the renderer (ADR 0120 slice 3, D-543); their payloads are in `docs/guards.md` (D-242, O-66). No migration: both kinds were in the first schema, and `visual_comparison` already needs a commit.

The Scanner's filing step writes two kinds on its own ideas (migration 0018, D-301, O-93), each on the scan's commit, `ref` `scan:<scan id>`, `recorded_by` `runner:scanner`, under the project lock, so neither has an ingest key: `scan_scope_update`, a new finding with the same check in the same file folded into an open scanner idea, payload `{check, path, line, target, dedupeKey}`; and `scan_not_found`, a scan that found none of the idea's findings, payload `{note}` with the fixed text "No longer found by the scanner at commit X.", once per commit. Repository paths and fixed text only. `factory_api` and `factory_ingest` cannot insert either.

Rule: a guard reads only evidence whose `commit_sha` equals the PR's current head commit. A new commit makes earlier verdicts stale automatically.

## decisions (append-only; status changes through new rows)

| Column         | Type        | Notes                                                                             |
| -------------- | ----------- | --------------------------------------------------------------------------------- |
| id             | uuid pk     |                                                                                   |
| project_id     | uuid fk     |                                                                                   |
| node_id        | uuid null   |                                                                                   |
| kind           | text        | `approval`, `answer`, `council_decision`, `interview_answer`, `product_direction` |
| scope          | jsonb       | What it covers: option id, one exact commit, a request id                         |
| text_verbatim  | text        | Didi's words copied exactly. Other actors' text is not verbatim                   |
| by_actor       | text        | `didi` or a role                                                                  |
| recorded_at    | timestamptz |                                                                                   |
| status         | text        | `active`, `reversed`, `superseded`                                                |
| supersedes_id  | uuid null   |                                                                                   |
| reversed_by_id | uuid null   |                                                                                   |

A visual approval that names the approved option keeps it as `scope.option` (the option's folder name), only when the visual-approval request's payload lists it in `options` (D-242, O-66). A Request changes or Reject answer keeps the options it names as `scope.options`, a list of names from the same list (D-254, O-68). A gate request reopened because an answer broke one of the approval form's rules carries the old payload plus `note`, the one-line reason (D-254). The planning chat's submission records the product direction and each of Didi's answers with `by_actor` `planning` (`scope.source` `planning_chat`; an answer's scope also holds its `question` and `index`), and only the runner records the accepted plan, as a `council_decision` with `scope.kind` `plan_accepted` and `scope.recordedBy` `runner`, when Didi approves the plan-approval request (D-230, D-266, O-78) or the Council accepts a plan that needs no Didi (D-307, O-96). Since D-307 its `scope.acceptedBy` says who accepted it, `didi` or `council` (with `scope.needsDidiReason`, the Council's reason); one with no `acceptedBy` was recorded before and reads as Didi's. The submission's `agent_report` payload also holds `needsDidi {needed, reason}`. The Council's plan for a scanner idea is a `council_decision` by `council` with `scope {kind: "plan_proposal", topicKey: "council-plan:<idea id>", runId, needsDidi, productDirection, directionDecisionId}` and the plan as its text, next to a `product_direction` by `council` with `scope.source` `council_plan`. The same holds for an idea filed from a bot's out-of-scope finding, and a replan after Didi sent a Council plan back adds `scope.replanOf`, the id of Didi's answer (D-316, O-99). The Council's call on a visual approval is a `council_decision` by `council` on the item with `scope {topicKey: "visual-call:<node id>", gateRequestId, call, runId}`, `call` one of `small_tweak_council_would_approve`, `needs_didi` or `dropped` (no usable answer after a re-run); only the runner records it, and it is never on the visual-approval topic (D-270, O-80).

Note: because rows are append-only, a reversal inserts a new `decisions` row and records its id in `reversed_by_id` through a controlled path. The implementing agent proposes the exact mechanism in the M1 ADR (for example, a separate `decision_events` table).

### node_decisions

| Column      | Type                   | Notes                           |
| ----------- | ---------------------- | ------------------------------- |
| node_id     | uuid fk                |                                 |
| decision_id | uuid fk                | The decision the node relies on |
| pk          | (node_id, decision_id) |                                 |

When a decision is reversed, every node in this table for that decision is marked stale, and a Council question is created. The Council's answer gives a verdict for every stale node, which the runner records and applies (D-229, `src/core/council.ts`): `still_valid` clears the flag, `redo` clears it for a node still in an initial state of its track and otherwise sends the node back to the start of its track with the redo move (D-231), and `cannot_decide` sends the node to Didi with one gate request. A merged node gets a new rework item in its track's start state, linked to it with a `reworks` edge, and its flag is cleared (D-233, O-55). A flag stays set while another reversal of a decision the node relies on has no Council verdict for it (O-50, O-51). The runner also links each node the answer gives a verdict for to the Council's `council_decision`, whose scope (`topicKey`, `runId`, `reversedDecisionId`, `verdicts`, `clearedNodeIds`) names the nodes whose flags it cleared; `council_redo_recorded` reads both (O-51). When Didi answers a reversal's gate request, a follow-up Council question on the same reversal (a `gate_requests` row with `didiDecisionId` in its payload) gets one more Council answer, and for each node the latest answer on a reversal counts (D-234, O-56).

## gate_requests

| Column                                    | Type        | Notes                                                                                                                                                                                               |
| ----------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id                                        | uuid pk     |                                                                                                                                                                                                     |
| project_id                                | uuid fk     |                                                                                                                                                                                                     |
| node_id                                   | uuid null   |                                                                                                                                                                                                     |
| topic_key                                 | text        | Same topic, newer request replaces older                                                                                                                                                            |
| kind                                      | text        | `visual_approval`, `new_credentials`, `drop_data`, `dns`, `pii_access`, `spend`, `send_message`, `production_deploy`, `scope`, `escalation`, `playbook_rule`, `privileged_path`, `council_question` |
| owner                                     | text        | `didi` or `council`                                                                                                                                                                                 |
| blocking                                  | boolean     | Blocking requests also raise a push alert                                                                                                                                                           |
| payload                                   | jsonb       | Question, links, options, the diff against locked product direction                                                                                                                                 |
| approval_url                              | text null   | Windmill resume or approval page link                                                                                                                                                               |
| status                                    | text        | `open`, `answered`, `superseded`, `expired`, `cancelled`                                                                                                                                            |
| decision_id                               | uuid null   | The recorded answer                                                                                                                                                                                 |
| superseded_by                             | uuid null   |                                                                                                                                                                                                     |
| created_at, answered_at, last_notified_at | timestamptz |                                                                                                                                                                                                     |

Constraint: a unique partial index on (topic_key) where status = `open`. The reference `superseded_by` is checked when the transaction commits (migration 0016, O-88), so a newer request can supersede the open one in one transaction: the open one is closed naming the newer, then the newer is inserted.

A node's requests of every topic and status are read by `node_id`, oldest first (`listGateRequestsForNode`, D-305): a cancel's move closes the item's open requests in its transaction. No index was added; the table is small and read by node only there.

The cancel (D-308, O-97) uses existing kinds only: a work item's "is this still needed?" question is a `council_question` owned by the Council on `still-needed:<item id>`, not blocking, payload `{reason, ...}`; the request for Didi to confirm a Council stop is a `scope` request owned by `didi` on `cancel-request:<node id>`, not blocking, payload `{question, title, councilDecisionId, councilNote, itemIds}`. Didi's own cancel is a `decisions` row of kind `answer` by `didi` with `scope {kind: "cancel", via: "cancel_item"}` and Didi's reason as its text.

The `scope` kind is also used for a held work item's release request (D-269, O-77): not blocking, on `hold-release:<node id>`, payload `{question, title, description, ideaId?, note?}` (a rework item has no idea of its own) and no options, opened by the Triage handoff and again only when Didi asks from the daily check's held-items list (D-272, O-90); and for the planning chat's plan-approval request (D-266, O-78): blocking, on `plan-approval:<idea id>`, payload `{question, title, plan, productDirection, answers, ideaId, submissionId, source, needsDidi}` and no options (`source` and `needsDidi` since D-307; the plan may be the Council's for a scanner idea). A Council planning question with no usable answer opens one non-blocking `escalation` request for Didi on `council-plan:<idea id>` (D-307).

A run's request to trust a documentation site (ADR 0119 slice 4c, D-473 to D-475, O-172) reuses `new_credentials`, the approve-once kind for new secrets, credentials or wider permissions, so it needs no migration: owner `didi`, not blocking, on no node, on `docs-site:<host>`, payload `{question, host, reason, foundBy: {role, nodeId, runId}}`. It is asked once across projects, so the runner reads a topic's requests in every project, oldest first (`listGateRequestsByTopic`, exact or by prefix), on its existing grant; no index was added, since the table is small. Didi's Approve adds the host to the setting `trusted_docs_hosts` with the existing setting write, under the row lock `lockSetting` takes (`select ... for update`, which the runner's update grant on settings covers), and the add reads the setting's logged changes (`listSettingChanges`, `settings_log`, which the runner could already read) so that it happens once.

## runs

| Column                 | Type         | Notes                                                                                                                                                                                |
| ---------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| id                     | uuid pk      |                                                                                                                                                                                      |
| project_id             | uuid fk      |                                                                                                                                                                                      |
| node_id                | uuid null    |                                                                                                                                                                                      |
| bot                    | text         | Role bot name                                                                                                                                                                        |
| agent_id               | text null    |                                                                                                                                                                                      |
| runtime                | text         | The bot file's agent image, `opencode` or `claude-api` (`docs/bot-files.md`)                                                                                                         |
| model                  | text         |                                                                                                                                                                                      |
| head_sha               | text null    | The PR head commit the run was dispatched for. The API stores a QA verdict against it (ADR 0112)                                                                                     |
| pr_number              | integer null | The pull request a QA run reviews (migration 0003), or a close run closes (D-318). One active QA run per project, PR and head commit                                                 |
| bot_version            | text         | The bot file's content hash, `sha256:<hex>`: the prompt and schema version behind the result (`docs/bot-files.md`)                                                                   |
| started_at, ended_at   | timestamptz  |                                                                                                                                                                                      |
| outcome                | text         | `success`, `fail`, `timeout`, `cancelled`, `budget_exceeded`, `usage_exhausted`                                                                                                      |
| turns                  | integer null |                                                                                                                                                                                      |
| minutes                | numeric null |                                                                                                                                                                                      |
| cost_usd               | numeric null | Worked out by the core when the end is recorded, from `tokens` and `model_price` at the served tier (ADR 0114 section 2, migration 0008)                                             |
| tokens                 | jsonb null   | `uncachedInput`, `cachedInput`, `output`, and `cacheWriteInput` where the provider reports it (D-185)                                                                                |
| budget                 | jsonb        | The limits applied to this run: `maxTurns`, `maxMinutes`, `maxUsd` (ADR 0107)                                                                                                        |
| parent_run_id          | uuid null    | A bot run that dispatched agents                                                                                                                                                     |
| transcript_ref         | text null    | Where the transcript is kept. Never inline secrets                                                                                                                                   |
| usage_exhausted_cause  | text null    | `rate_limit`, `capacity` or `out_of_credit`. Set exactly when the outcome is `usage_exhausted` (migration 0003)                                                                      |
| retry_after_seconds    | integer null | The provider's retry-after, only on a `usage_exhausted` end (migration 0003)                                                                                                         |
| task_type              | text         | From `contracts/task-types.yaml`, for example `developer:code` (ADR 0114 section 1, migration 0005)                                                                                  |
| provider               | text         | The provider entry name, as in the egress proxy's provider list, for example `anthropic` (migration 0005)                                                                            |
| model_family           | text         | From the model catalog. The QA independence rule reads it here (migration 0005)                                                                                                      |
| service_tier_requested | text         | `standard`, `flex` or `priority` (migration 0005)                                                                                                                                    |
| service_tier_served    | text null    | `standard`, `flex`, `priority` or `mixed`, from the provider's responses. Null when none reported it (migration 0005)                                                                |
| routing_policy_version | text         | The `model_routing_policy` version the route came from (migration 0005)                                                                                                              |
| model_catalog_version  | text         | The `model_catalog` version the family and price came from (migration 0005)                                                                                                          |
| capacity_retries       | integer null | Flex capacity rejections retried inside the run, at least 0 (ADR 0114 section 9, migration 0005)                                                                                     |
| capacity_wait_seconds  | integer null | Time spent waiting on those retries, at least 0 (migration 0005)                                                                                                                     |
| first_token_ms         | integer null | Time to the first output token of the first request, where the runtime reports it (migration 0005)                                                                                   |
| reported_cost_usd      | numeric null | The runtime's own cost figure, kept to compare with `cost_usd` (migration 0005)                                                                                                      |
| handle                 | jsonb null   | What the runtime's `start` returned, to poll or cancel the run. An object, never a credential (migration 0006)                                                                       |
| model_price            | jsonb null   | The route's model entry from the catalog version on the run, copied at admission: `tiers` and `pricePerMTok`. An object (migration 0008)                                             |
| question_topic         | text null    | Only on a Council run: the topic key of the question it answers, `escalation:<node id>`, `decision-reversed:<decision id>` or `visual-call:<node id>` (migration 0014, D-228, D-270) |

A run is active while `ended_at` is null. Dispatch admission reads the active runs (index `runs_active`) under one advisory lock, in the transaction that inserts the run (ADR 0106 section 7, `src/core/runs.ts`).

A Triage run's `head_sha` is the commit of the repo map its input carried (D-251, O-72): the runner checks its answer against the map at that commit. Only a QA run's `head_sha` is a pull request's head.

Each work item the Triage handoff creates gets one `decision_point_records` row in the handoff's transaction: decision point `triage_track`, decider `triage_answer_path_rule_v1`, the hash of the item's title, description and paths, the output `{track, pathTrack, agrees, runId, key}` and confidence 1 for a code, infra or docs track the path rule confirms, 0.5 for design, which only Triage's judgement decides (D-264, O-73). No text from the answer is in the record.

The route (`model` and the columns from `task_type` to `model_catalog_version`) is chosen by `src/core/routing.ts` when the run is admitted and written in the same transaction, with a `decision_point_records` row (decision point `model_route`, decider `model_route_rule_v1`, confidence 1). The route columns are not null with no default: migration 0005 stops if `runs` already holds a row, because a run recorded before routing has no route to fill in.

The run's state API token is stored in `run_tokens` (one row per run, only the token's SHA-256 hash) in the transaction that inserts the run. It expires at the run's start plus its `maxMinutes` plus 15 minutes, and ending the run revokes it in the transaction that records the end (ADR 0102, `src/core/run-tokens.ts`).

The columns from `service_tier_served` to `reported_cost_usd` are written when the run's end is recorded, in the same transaction, from what the runtime reported in its result line (`src/core/runs.ts`, `recordEnd`); each is null when the runtime could not report it. The Messages API image reports the served tier (one tier when every response named the same one, `mixed` when they differ or only some named one), its Flex capacity retries and the whole seconds it waited on them (0 and 0 when it retried nothing). The OpenCode image (D-222) reports no served tier, since OpenCode 1.19.5 reports none, and capacity retries only for a run that ended on a retryable Flex capacity rejection: OpenCode's fixed 5, with no wait seconds (O-28). The Claude Code fallback image reports the one served tier Claude Code names, and no capacity retries, since it cannot count Claude Code's own. When the image reports no served tier, as the OpenCode image never does, the Kubernetes runtime fills `service_tier_served` from the tiers the run's egress proxy read in the provider's responses: one tier when every response that named one named the same, `mixed` when they differ, and null when none named one; responses that named none do not count (D-423, ADR 0114 section 8, O-151). No runtime reports `first_token_ms` yet. `reported_cost_usd` is the runtime's own cost figure, kept to compare with `cost_usd`.

`model_price` is the route's entry from the model catalog version in `model_catalog_version`: the tiers the provider supports for the model and its US dollar price per million tokens at each tier, as `{"tiers": ["standard"], "pricePerMTok": {"standard": {"input": 2, "cachedInput": 0.2, "cacheWrite": 2.5, "output": 10}}}`. The core copies it onto the run in the transaction that admits it and never changes it (migration 0008, O-25). The runner passes the same copy to the agent, whose dollar limit prices each request from it, and the runner does not start a run without one. `cost_usd` is worked out from it when the end is recorded (`src/core/run-cost.ts`), so a later catalog change never changes how a recorded run is priced (D-162): uncached input at `input`, cached input at `cachedInput`, cache writes at `cacheWrite` or, when the catalog lists none, at `input`, and output at `output`, per million tokens. The tier priced is the served tier when the run reports one tier the provider supports for the model; a `mixed` or null served tier, or an unsupported one, is priced at Standard (ADR 0114 section 8). A supported tier with no catalog price is priced at the highest cost any of the model's prices gives (O-26). `cost_usd` is null when the runtime reported no tokens, or the run has no usable `model_price`.

After a `usage_exhausted` end with cause `capacity`, the next dispatch of the item for the same task type reads that run's route. With `onCapacity: "next_candidate"` it takes the first candidate after it that passes the hard rules, without the `usage_exhausted_wait_minutes` wait; when none passes, it waits and then takes the first candidate, as for `wait` (D-221). The route's decision record says which happened (`afterCapacity`: `next_candidate`, `wait` or `no_later_candidate`).

`handle` is written once, after the runtime started the run, in one transaction with the run's `dispatch_record` evidence and its dispatch move (`src/core/run-start.ts`), and only while the run has not ended. It is jsonb because a handle is a small structured value: the Kubernetes runtime's is the run id, namespace, run spec and limits, the runtime interface keeps it generic, and Postgres checks it is valid JSON. Null means the run never started, or is still starting.

## counters

| Column     | Type            | Notes                   |
| ---------- | --------------- | ----------------------- |
| node_id    | uuid fk         |                         |
| kind       | text            | `failure` or `qa_round` |
| count      | integer         |                         |
| updated_at | timestamptz     |                         |
| pk         | (node_id, kind) |                         |

Rules (Proposed interpretation, to confirm in the M1 ADR):

- `failure` increments when a transition guard fails after a bot reports done, when a QA or staging check fails, and when dispatch fails repeatedly. It does not increment on every red CI run during development. At 3 the item goes to Escalated to Council.
- `qa_round` counts QA verdicts that failed. At 3 the item goes to Escalated to Council.
- Both reset when the Council records a decision that resolves the escalation, and when the item reaches Done.

Built (M3.4 and M3.5). A failed staging check, or a failed staging deploy covering the merge commit (D-225), adds one to `failure` in the transaction of its move back (`src/core/staging.ts`). QA's fail move adds one to `qa_round` and to `failure` in its transaction (`src/core/run-reports.ts`, O-41). A Developer's or Designer's done report refused on its guards, and a failed start after another one in a row, each add one to `failure` with a `failure_count` evidence row in the same transaction, once per run (`src/core/failures.ts`, O-43, O-44). An option capture refused for a reason the Designer caused adds one the same way, once per item and head (`cause` `capture_refused`, O-89), and so does a Developer's or Designer's run that started and ended `fail` or `timeout`, once per run, before the runner starts the item's next run (`cause` `run_failed`, D-413, O-142); a `cancelled` run adds nothing. The move to Done resets both counters in its own transaction, and so does the move back out of Escalated to Council or Escalated to Didi (`src/core/escalations.ts`, O-46). The escalation follows as its own move once `failure` reaches `failure_threshold`.

## settings

| Key                                      | Default                  | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kill_switch`                            | false                    | When true, the runner takes no transitions and dispatches nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `dry_run`                                | true until cutover       | When true, the runner records planned actions (transitions with mode `dry_run`) and acts on nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `paused_projects`                        | []                       | The ids of the projects that Didi paused in the app (ADR 0129, migration 0052). They start no agent run and merge nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `reconcile_interval_minutes`             | 120                      | Every 2 hours until Kubernetes hosts Windmill, then 5 (D-164)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `windmill_monthly_execution_limit`       | 1000                     | Windmill Cloud free tier (D-163)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `windmill_alert_percent`                 | 80                       | Alert Didi at this share of the monthly limit (D-167)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `failure_threshold`                      | 3                        |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `qa_round_cap`                           | 3                        |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `pii_credential_ttl_minutes`             | 60                       | Enforced by the runner                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `stall_phone_alert_after_minutes`        | 60                       | After this a stalled item raises a push alert                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `daily_spend_call_usd`                   | 25                       | A phone call fires when daily spend passes this                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `spend_alert_usd`                        | to set                   | Alert threshold. Work continues                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `usage_exhausted_wait_minutes`           | 30                       | Wait before a dispatch queued by a `usage_exhausted` end is tried again, or the provider's retry-after if longer (migration 0003)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `gate_request_expiry_days`               | 7                        | An unanswered gate request expires after this many days (D-199, migration 0004)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `staging_deploy_attention_after_minutes` | 60                       | An item in Verifying on staging with no staging deploy recorded for longer than this goes on the attention list (D-225, O-40, migration 0012)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `agent_cluster_max_active_runs`          | not seeded               | Active runs allowed across the cluster's agents pool. Sized to that pool at first hosting. While unset, every dispatch is refused                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `model_routing_policy`                   | version `2026-12-31.1`   | Per task type, the ordered route candidates (provider, model, tier, optional `failFast`) and `onCapacity`, plus `qaIndependence`. Seeded with Claude Sonnet 5.5 for every task type and Claude Opus 5.5 for `qa:review`, Anthropic, Standard, `model_id` (D-185, D-186, ADR 0114 section 5, migration 0005). Migrations 0019 to 0041 each change an entry only where it is still the one the migration before set. Today: the close task types on Sonnet (D-324); `developer:code` and `developer:infra` on Qwen3 Coder 480B Turbo (D-421), `designer` on MiniMax M3 (D-527), `qa:review` and `council` on DeepSeek V4.1 Flash (D-666, migration 0068), all on DeepInfra at Flex; `triage` on Kimi K2.6 (D-531, D-566) and `chat` on DeepSeek V4 Pro (D-609), both on DeepInfra at Standard; `qaIndependence` `family` (D-452). Migration 0038 routed `qa:visual` to Nemotron 3.5 Super VL on DeepInfra at Standard (D-525); D-550 removed the task type, and migration 0041 removes that entry (D-551)                                 |
| `model_catalog`                          | version `2026-12-06.1`   | Per model: provider, family, supported tiers, price per million tokens per tier, output cap, price source and date. Seeded with the two models the policy uses, at Anthropic list prices (`docs/costs.md` section 2). Migration 0025 sets Claude Sonnet 5.5's cached input price to 0.10, its list price since 2026-11-06, where it is still the seeded 0.20 (O-150). Migrations 0024, 0026, 0027, 0038 and 0039 add DeepInfra models, each at the Standard and Flex prices (Nemotron's at Standard only) and the output cap that DeepInfra's public model list gave on the dates each of them was read: `Qwen/Qwen3-Coder-480B-A35B-Instruct-Turbo` (D-421), `deepseek-ai/DeepSeek-V4-Pro-0813` (D-425), `deepseek-ai/DeepSeek-V4.1-Flash-1017` and `moonshotai/Kimi-K2.6` for the weekly model test (D-429, O-156), `nvidia/NVIDIA-Nemotron-3.5-Super-VL` (D-525) and `MiniMaxAI/MiniMax-M3` (D-527). Kimi K2.6 is also Triage's model since migration 0040 (D-531). Nemotron stays listed with no route since migration 0041 (D-551) |
| `model_providers_approved`               | `anthropic`, `deepinfra` | Providers that passed D-154, each with the decision that approved it (D-171, D-208) and what the approval `covers`: `all` models, or `self_hosted` only (DeepInfra, D-219). A `self_hosted` provider cannot route to a catalog model marked `resold`. Only Didi changes it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `model_output_token_needs`               | 16000 per task type      | Output tokens each task type needs. A candidate whose catalog cap is lower is not chosen (ADR 0114 hard rule 4, O-14). Migration 0019 gives the close task types their role's value (D-324). Migration 0038 adds `qa:visual` at 16000 (D-525), and migration 0041 removes it (D-551)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `flex_capacity_retries`                  | 3                        | Flex capacity rejections (a 429 with an overload error) one run retries, after 30 seconds doubling, at most 5 minutes each, counted against the run's minute limit. Then the run ends `usage_exhausted` with cause `capacity` (ADR 0114 section 9, migration 0007)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `max_rejected_model_requests`            | 6                        | Requests the run's egress proxy lets through after the upstream answered 429. They do not count against the model request ceiling; past this the proxy answers 403 and the run ends `budget_exceeded` (ADR 0114 section 9, migration 0007). Migration 0009 raises the seeded 5 to 6, the requests OpenCode makes on one Flex 429 (D-223)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `model_eval`                             | cap 10 USD               | The weekly model test's plan (ADR 0117, migration 0027, O-156): `capUsd`, the weekly cap that Claude's baseline counts toward (D-204); `weekly`, the models the test picks from (D-671, migration 0071), each with provider, tier and the case roles it runs (`qa`, `triage` and `council`; `chat`, `developer`, `platform` and `designer` are possible since migration 0070, ADR 0141) (all on DeepInfra); `baseline`, a monthly baseline, empty since migration 0073 (D-685; before it, Claude Opus 5.5 for QA and Sonnet 5.5 for Triage and the Council); `baselineCadence`, only `first_run_of_month` (the first Job of each calendar month, UTC); `keyPaths`, each provider's Windmill key path, which must be `eval/models/<provider>` (D-433). Read by `src/core/model-eval.ts`; a malformed value starts no Job                                                                                                                                                                                                                 |
| `package_registries`                     | four projects            | The package registries each project's Developer and Designer runs may reach, by project slug, for example `{"rehearsal": ["registry.npmjs.org"]}` (D-187, `docs/bot-files.md`). Migrations 0037 and 0065 add the npm registry for form-trial, foreman-app, ankr and r2-test, keeping entries already set (D-505, O-187), and the New project form adds it for each new project. A project with no entry gets none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `trusted_docs_hosts`                     | first list of 14 hosts   | The one trusted documentation list every project's runs share (D-474, ADR 0119 slice 4c, migration 0033): a JSON array of at most 50 canonical host names, sorted, each once. A run whose bot file declares `docs_lookup` reads only these hosts through its egress proxy; a missing or empty list gives no lookup, and a malformed one refuses the run. Seeded with 14 hosts for Didi to approve entry by entry. Didi's Approve on a run's site request adds one host (`updated_by` `runner`); any other add is a pull request                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `shared_model_keys`                      | the rehearsal's keys     | The project whose model keys every project without its own uses (D-499, migration 0035), `{"project": "rehearsal"}`: a run reads its provider's key at the project's own path, `projects/<slug>/models/<provider>`, and only when Windmill reports none there, at this project's. Any other failed read refuses the run. A malformed value refuses every run that reads it; no setting turns the fallback off                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `designer_identity`                      | the Designer's email     | The git email the Designer commits with (D-503, migration 0036), `"designer@foreman.invalid"`, as its image sets it. Read by no guard since D-550, which removed `spec_edited_by_designer_only`, the guard that refused a spec any other author changed. A fixed label, not a secret.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Columns: key (pk), value jsonb, updated_by, updated_at. Changes to settings are logged.

Roles: the receiver's `factory_ingest` reads only the `kill_switch` and `dry_run` rows (migration 0020, O-101), and writes none. It reads them before it starts the staging deploy (O-116) or the removal of `BOOTSTRAP_TOKEN`'s access (O-114); capture's due check, which it read them for first, runs in the ingest flow since O-128.

## github_deliveries (append-only, migration 0002)

One row per GitHub webhook delivery the receiver authenticated (ADR 0113 section 3). Never the payload. A delivery the receiver hands to the ingest flow, because its evidence needs a GitHub read, is `recorded` with the reason `handed to the ingest flow`; the flow's run result says what evidence it recorded (D-381, O-128).

| Column      | Type        | Notes                                                     |
| ----------- | ----------- | --------------------------------------------------------- |
| delivery_id | text pk     | `X-GitHub-Delivery`. A replayed id records nothing new    |
| event_type  | text        | `X-GitHub-Event`                                          |
| repository  | text null   | `owner/name`, null when a signed payload named none       |
| received_at | timestamptz |                                                           |
| outcome     | text        | `recorded`, `ignored`, `rejected`                         |
| reason      | text null   | A short fixed reason from the ingestion code, at most 200 |

Roles: the receiver's `factory_ingest` inserts rows and can read only `delivery_id` (needed to skip a known id). The runner reads them for the daily check.

## app_sessions (migration 0046)

One row per sign-in to Foreman's app (ADR 0126, D-582).

| Column         | Type             | Notes                                                                   |
| -------------- | ---------------- | ----------------------------------------------------------------------- |
| token_hash     | text pk          | SHA-256 of the session's token. The token itself is only in the browser |
| signed_in_with | text             | `google` or `passkey`                                                   |
| passkey_id     | text null fk     | The passkey it was started with, or that was registered in it (0048)    |
| created_at     | timestamptz      |                                                                         |
| last_used_at   | timestamptz      | Written at most once an hour. A session unused for 30 days has ended    |
| expires_at     | timestamptz      | 90 days after `created_at`                                              |
| ended_at       | timestamptz null | Set on sign-out, or when the passkey is removed                         |

Roles: the app's `factory_app` (migration 0046, D-580) inserts, reads and ends sessions. Of the other tables it reads named columns of `projects`, `nodes`, `edges`, `transitions`, `runs`, `github_deliveries` and `scans` (not `summary`), all of `daily_checks`, `model_bill_days`, `hosting_bills`, `server_use_days` and `project_health`, the outcome, counts and cost in `model_eval_results` (migrations 0056 and 0057), `gate_requests` (Didi's open requests only, without `approval_url`) and twelve rows of `settings`, and writes none. It may call `app_change_setting` (migration 0052, D-601), which changes five settings within fixed bounds, with `didi:app` as the author. The chats and the answers below are its own.

## app_passkeys (migration 0048)

One row per device registered to sign in to the app (ADR 0126 slice 3c, D-393).

| Column       | Type             | Notes                                                                                      |
| ------------ | ---------------- | ------------------------------------------------------------------------------------------ |
| id           | text pk          | The credential's id, as WebAuthn sends it                                                  |
| public_key   | bytea            | Not a secret. The private key never leaves the device                                      |
| counter      | bigint           | The device's own count of uses. One that goes back is refused, as a copied passkey's would |
| transports   | text[]           | A hint for the browser on how to reach it                                                  |
| name         | text             | What Didi called the device                                                                |
| created_at   | timestamptz      |                                                                                            |
| last_used_at | timestamptz null |                                                                                            |
| removed_at   | timestamptz null | Set when Didi removes it. It then signs nobody in                                          |

Roles: `factory_app` inserts and reads, and updates only `counter`, `last_used_at` and `removed_at`.

## chats, chat_messages, chat_plans, chat_calls, chat_builds (migrations 0049 and 0051)

The conversations of Foreman's app (ADR 0128, D-593). All five are append-only. The rules for what an entry means are in `src/core/chat.ts`.

`chats`: the main chat, which the migration adds, and one row for each thread.

| Column     | Type         | Notes                                                                       |
| ---------- | ------------ | --------------------------------------------------------------------------- |
| id         | text pk      | `main`, or a thread's UUID, which is also its piece of work's id in the app |
| project_id | uuid null fk | `projects`. Null for the main chat only                                     |
| title      | text         | The idea in a few words. A plan's own title takes its place in the app      |
| created_at | timestamptz  |                                                                             |

`chat_messages`: what happened in a conversation, in order.

| Column  | Type          | Notes                                                                                                                                                                                                                                                            |
| ------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id      | uuid pk       | For Didi's own, made by the app, so sending one twice stores it once                                                                                                                                                                                             |
| chat_id | text fk       | `chats`                                                                                                                                                                                                                                                          |
| seq     | bigint unique | The order. Each write takes the conversation's advisory lock first, so none appears behind one already read                                                                                                                                                      |
| kind    | text          | `didi`, `persona`, `asked` (a persona was asked to speak), `failed` (a turn gave no answer), `retry` (Didi asked again)                                                                                                                                          |
| body    | jsonb         | The rest of the entry: the text, choices or card, the persona, the reason or the failure's fixed code, and `seen`, the last event the persona had read when it was written. A drawing's card also holds its `page`, and Didi's pick on one its `pick` (ADR 0142) |
| at      | timestamptz   |                                                                                                                                                                                                                                                                  |

`chat_plans`: each version of a thread's plan card, whole. `chat_id` and `version` are its key, `content` holds what was settled, the draft and whether it is ready, and `hash` is the SHA-256 that "Build it" names.

`chat_calls`: one row for each turn that reached a model: `chat_id`, `persona`, `provider`, `model`, `tier`, `requests` (two when the first answer could not be used), `tokens`, `cost_usd` and `at`. No text.

`chat_builds` (migration 0051, ADR 0129): Didi's tap on "Build it", at most one for each thread: `chat_id`, `plan_version`, `hash` and `at`. The runner submits and approves that plan. The idea it makes has the thread's id.

`chat_early_starts` (migration 0060, ADR 0135): Didi's tap on "Start it anyway" for a tapped plan that waits for other work, at most one for each: `chat_id` and `at`. The runner then stops waiting.

Roles: `factory_app` inserts and reads. The runner reads.

## project_taps, project_tap_events (migration 0066)

Didi's tap on "Create project" on a card of the main chat, and what the runner made of it (ADR 0139). Both are append-only. The rules are in `src/core/project-proposals.ts`.

`project_taps`: `message_id` (the chat message that holds the card), `try` (1 for "Create project", one more for each "Try again") and `at`. The first two are its key. The first plan's thread gets the message's id.

`project_tap_events`: `seq`, `message_id`, `try`, `kind`, `reason` and `at`. The kinds are `started` (a flow took the try), `storage`, `repository`, `recorded` (the project's row is there), `set_up` (the form did all it does), `address` (the name answers), `site` (a build of the project's CI is served) and `stopped`, the only one with a `reason`, a fixed code.

Roles: `factory_app` adds taps and reads events. The runner adds events and reads taps.

## app_answers (migration 0055)

Didi's answers to open requests from the app (ADR 0131, D-610). Append-only.

| Column          | Type        | Notes                                                                   |
| --------------- | ----------- | ----------------------------------------------------------------------- |
| gate_request_id | uuid pk fk  | `gate_requests`. One answer for each request                            |
| choice          | text        | `approve`, `changes_requested`, `reject` or `stop` (migration 0058)     |
| options         | text[]      | The names of the request's options it picks                             |
| words           | text        | As Didi typed them, at most 8,000 characters. Empty when there are none |
| at              | timestamptz |                                                                         |

Roles: `factory_app` inserts and reads. The runner reads an answer whose request is still open, checks it again and records it as a decision.

## app_closures (migration 0059)

What Didi closed or archived in the app (ADR 0134, D-625). Append-only. The newest row about a plan or a project counts.

| Column     | Type        | Notes                                                                                          |
| ---------- | ----------- | ---------------------------------------------------------------------------------------------- |
| id         | bigint pk   | The order                                                                                      |
| work_id    | text        | The plan: its idea, a thread that has no idea yet, or an item with no idea. Null for a project |
| project_id | uuid fk     | `projects`. Null for a plan                                                                    |
| mark       | text        | `wont_do` or `already_done` for a plan, `archived` for a project, `reopened` for either        |
| reason     | text        | As Didi typed it, at most 2,000 characters. Empty when there is none                           |
| at         | timestamptz |                                                                                                |

Roles: `factory_app` inserts and reads. The runner reads.

## project_summaries and the plan views (migration 0053, ADR 0128, D-602)

`project_summaries`: the newest repo map brief of each project: `project_id` (its key), `commit_sha`, `summary` and `at`. The runner writes it when Triage reads the map. The app's role reads it.

`app_accepted_plans` and `app_returned_plans` are views for the app's role, which reads neither `decisions` nor `evidence`. The first holds each active `plan_accepted` with its title, plan, product direction and who accepted it. The second holds Didi's words on each plan they sent back.

## daily_checks (migration 0047)

One row per daily check, for the app's daily report (ADR 0126, slice 3b). Counts and one amount, and none of the check's words. Append-only.

| Column               | Type         | Notes                                                                         |
| -------------------- | ------------ | ----------------------------------------------------------------------------- |
| id                   | uuid pk      |                                                                               |
| made_at              | timestamptz  | The app shows the newest of each Toronto day                                  |
| moved_forward        | integer      | Ideas and items that took a step towards done in the check's 24 hours         |
| waiting_for_didi     | integer      | Open requests Didi owns                                                       |
| blocking_for_didi    | integer null | How many of those hold work up. Null before migration 0057                    |
| longest_wait_minutes | integer null | How long the oldest has waited, 0 when none waits. Null before migration 0057 |
| spent_usd            | numeric      | The recorded cost of the runs that ended in the 24 hours                      |
| scans                | integer      | Projects whose last scan ran in the 24 hours                                  |
| scans_failed         | integer      | Of those, how many failed                                                     |
| scan_findings        | integer      | What those scans found                                                        |
| scan_new_ideas       | integer      | The ideas they filed                                                          |

Roles: the runner inserts and reads. `factory_app` reads.

## model_bill_days (migration 0061)

One row per model provider and Toronto day: what it billed, for the app's Insights (ADR 0132, D-623). The daily check writes the finished days and reads the latest ones again, since a bill can still grow.

| Column   | Type        | Notes                                                                                      |
| -------- | ----------- | ------------------------------------------------------------------------------------------ |
| provider | text        | `deepinfra`. Primary key with `day`                                                        |
| day      | date        | The Toronto day                                                                            |
| models   | jsonb       | Per model: name, dollars, requests, tokens read, cached and written. Empty without any use |
| read_at  | timestamptz | When this reading was made                                                                 |

Roles: the runner inserts, updates and reads. `factory_app` reads.

## hosting_bills (migration 0062)

One row per hosting provider and month: what it billed, for the app's Insights (ADR 0132, D-649). The daily check replaces the running month's row, and the last month's.

| Column         | Type        | Notes                                                         |
| -------------- | ----------- | ------------------------------------------------------------- |
| provider       | text        | `digitalocean`. Primary key with `month`                      |
| month          | text        | As YYYY-MM                                                    |
| usd            | numeric     | The bill so far, tax included                                 |
| tax_usd        | numeric     | The tax in it                                                 |
| billed_through | timestamptz | What the amount covers: up to this moment, or the month's end |
| read_at        | timestamptz | When this reading was made                                    |

Roles: the runner inserts, updates and reads. `factory_app` reads.

## server_use_days (migrations 0062 and 0063)

One row per server and Toronto day: how busy it was (D-649). DigitalOcean forgets a server's numbers about two weeks after they were made, so this is the lasting copy.

| Column  | Type        | Notes                                                                                    |
| ------- | ----------- | ---------------------------------------------------------------------------------------- |
| server  | text        | The server's `id` in `src/core/app-servers.ts`. Primary key with `day`                   |
| day     | date        | The Toronto day                                                                          |
| steps   | jsonb       | Per three hours: the start, the most memory in use in GB, and the processor's idle share |
| hosts   | text[]      | DigitalOcean's ids of the servers it was read from: two on a day it was replaced (D-650) |
| read_at | timestamptz | When this reading was made. Today's row is replaced the next day                         |

Roles: the runner inserts, updates and reads. `factory_app` reads.

## project_health (migration 0067)

One row per project: what needs a look in its repository, for the tiles on the app's Work page (ADR 0140, D-662). The reconcile flow replaces it on each pass. A project that could not be read keeps its row.

| Column         | Type         | Notes                                                                                                                                                    |
| -------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| project_id     | uuid pk, fk  |                                                                                                                                                          |
| main_passes    | boolean null | Whether main's newest commit passed its checks. Null while they run, or with none                                                                        |
| pull_requests  | jsonb        | Per open pull request: number, title, whether it is a version update, when it was opened, whether it passes. No drafts, none from a fork, none of a plan |
| security_holes | integer null | Serious known holes in what the project ships. Null when GitHub does not look for them                                                                   |
| code_findings  | integer null | Serious findings of the code scan. Null when there is no scan                                                                                            |
| read_at        | timestamptz  | When this reading was made                                                                                                                               |

Roles: the runner inserts, updates and reads. `factory_app` reads.

## scans (append-only, migration 0017)

One row per run of the Scanner's stage 1 over one project's repository (D-299, D-300, O-92). A scan is about a project, not a node, so it is not evidence.

| Column      | Type        | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id          | uuid pk     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| project_id  | uuid fk     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| commit_sha  | text null   | The full commit scanned. Required when `outcome` is `scanned`                                                                                                                                                                                                                                                                                                                                                                                                         |
| outcome     | text        | `scanned` or `failed`                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| summary     | jsonb       | `scanned`: findings by check, the total, the new ideas (node id, title, check, class), merged and over-cap counts and the cap; since D-301 also the findings folded in (node id, title, check, dedupe key), the ideas no longer found (node id, title, state, `withdraw` or `asked_council`), and the findings the Job listed and where a check did not run, which the guard `scanner_finding_gone` reads. `failed`: the fixed name of the step that failed. No token |
| recorded_by | text        | `runner:scanner`                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| recorded_at | timestamptz |                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

Roles: only the runner (`factory_runner`) inserts and reads them; the daily check reads the latest per project, and the guard `scanner_finding_gone` the latest with outcome `scanned` (D-301). `factory_api` and `factory_ingest` have no access.

## model_eval_jobs (migration 0027)

One row per weekly model test Job (ADR 0117, D-430, D-432, O-156), written by the weekly flow before it creates the Job's objects and ended once, when a later run reads the Job's result or finds it failed. Only the end's columns change, once; a row is never deleted. At most one row has no end (a unique index), so two runs of the flow cannot both start a Job.

| Column           | Type             | Notes                                                                                                                                                         |
| ---------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id               | uuid pk          | The Job's id, also its run id (`FOREMAN_RUN_ID`) and in its object names (`eval-<id>`)                                                                        |
| week_start       | date             | The Sunday (UTC) its week starts on                                                                                                                           |
| started_at       | timestamptz      |                                                                                                                                                               |
| deadline_at      | timestamptz      | The Job's deadline: every planned run's minute limit and its start. The flow stops waiting 30 minutes past it                                                 |
| baseline         | boolean          | Whether the plan holds Claude's baseline                                                                                                                      |
| cap_usd          | numeric          | The weekly cap the Job was given                                                                                                                              |
| spent_before_usd | numeric          | What earlier Jobs of the week had spent, as the Job was told                                                                                                  |
| plan             | jsonb            | The plan: each entry's model, provider, tier, catalog price, roles and baseline flag, at most 12 entries since migration 0070. No secret                      |
| recorded_by      | text             | `runner:weekly-model-test`                                                                                                                                    |
| ended_at         | timestamptz null | Set once, with `outcome`                                                                                                                                      |
| outcome          | text null        | `finished` (its result was read, checked and stored) or `failed`                                                                                              |
| reason           | text null        | For `failed`: `start_failed`, `deadline`, `did_not_end`, `job_gone`, `job_failed` or `bad_result`                                                             |
| detail           | text null        | For `failed`: the Job's own error text, plain words only, at most 200 characters                                                                              |
| spent_usd        | numeric null     | `finished`: the result's total. `start_failed`: 0. Any other failure: null, its spend unknown, and the week starts nothing more since its cap counts as spent |

Roles: only the runner (`factory_runner`) inserts and reads rows, and updates only the end's columns (a column grant). `factory_api` and `factory_ingest` have no access.

## model_eval_results (append-only, migrations 0027, 0034 and 0070)

One row per run of a Job's result (D-430): a case on a model, as the Job reported it and the runner checked it (`src/core/model-eval-result.ts`). The daily check's summary reads them (`src/core/model-eval-summary.ts`).

| Column              | Type        | Notes                                                                                                                                                                                                                                                        |
| ------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| id                  | uuid pk     |                                                                                                                                                                                                                                                              |
| job_id              | uuid fk     | `model_eval_jobs`                                                                                                                                                                                                                                            |
| seq                 | integer     | Its place in the Job's order, from 1 to 300; unique per Job                                                                                                                                                                                                  |
| case_id             | text        | The case's id (`eval/cases/<id>`)                                                                                                                                                                                                                            |
| case_version        | integer     | The case's version: results are compared only within one version                                                                                                                                                                                             |
| role                | text        | `qa`, `triage`, `council`, and since migration 0070 (ADR 0141) `chat`, `developer`, `platform` or `designer`                                                                                                                                                 |
| model               | text        |                                                                                                                                                                                                                                                              |
| provider            | text        |                                                                                                                                                                                                                                                              |
| tier                | text        | The tier the plan asked for                                                                                                                                                                                                                                  |
| baseline            | boolean     | A run of Claude's baseline                                                                                                                                                                                                                                   |
| outcome             | text        | `correct`, `wrong`, `unusable`, `error` or `skipped` (the cap reached before it started)                                                                                                                                                                     |
| reason              | text        | A fixed code of its outcome: the score's or the run's own                                                                                                                                                                                                    |
| turns               | integer     |                                                                                                                                                                                                                                                              |
| tokens              | jsonb       | Uncached, cached, cache-write input and output tokens                                                                                                                                                                                                        |
| cost_usd            | numeric     | Priced at the tier each response reported, from the plan's catalog price                                                                                                                                                                                     |
| service_tier_served | text null   | One tier, `mixed`, or null                                                                                                                                                                                                                                   |
| minutes             | numeric     |                                                                                                                                                                                                                                                              |
| provider_error      | jsonb null  | Only for `provider_error`: the status and the error type, never a message                                                                                                                                                                                    |
| facts               | jsonb null  | Only for `correct` or `wrong`: QA's verdict and the files its findings name, Triage's item count, the Council's outcome and two flags, what a chat turn did, or how a building run ended and what its checks said. At most 2,048 bytes. Never a model's text |
| rejection           | text null   | Only for `discussion_rejected` (migration 0034, D-494): the rule the discussion broke, a fixed code (`EVAL_REJECTIONS`). Null on earlier rows and from a test image before D-494                                                                             |
| recorded_by         | text        | `runner:weekly-model-test`                                                                                                                                                                                                                                   |
| recorded_at         | timestamptz |                                                                                                                                                                                                                                                              |

Roles: only the runner inserts and reads them. `factory_api` and `factory_ingest` have no access. No personal data.

## project_secret_names (append-only, migration 0030)

One row each time the Set project secret form puts a product secret on a project's staging Worker (ADR 0118 appendix D, D-440, O-163). The value goes only to Cloudflare: the table has no column for it. Setting the same name again adds a row, since Cloudflare replaces the value and the record keeps when each set was made.

| Column          | Type        | Notes                                                                                                                 |
| --------------- | ----------- | --------------------------------------------------------------------------------------------------------------------- |
| id              | uuid pk     |                                                                                                                       |
| project_id      | uuid fk     | `projects`                                                                                                            |
| name            | text        | The secret's name: 1 to 64 uppercase letters, digits or underscores, a letter first, never `DB` or `ASSETS` (a check) |
| set_at          | timestamptz | When the form put it on the Worker                                                                                    |
| windmill_run_id | uuid null   | The form's Windmill run, when its id is a UUID; its arguments hold only a reference to the short-lived variable       |
| recorded_by     | text        | `runner:set-project-secret`                                                                                           |

Roles: only the runner (`factory_runner`) inserts and reads rows; no role updates or deletes one. `factory_api` and `factory_ingest` have no access. No personal data and no secret value.

## spec_versions

| Column       | Type        | Notes                                    |
| ------------ | ----------- | ---------------------------------------- |
| version      | text pk     | Git commit sha of the spec and contracts |
| content_hash | text        |                                          |
| loaded_at    | timestamptz |                                          |

## Invariants the library must enforce

1. A state change writes one `transitions` row and updates the node in one transaction, with `where version = :expected`. Zero rows updated means another job won. Retry from a fresh read.
2. `transitions` and `evidence` are never updated or deleted.
3. Only the legal moves in the contracts are allowed, and each transition's guard has passed at the time of the write.
4. A node in Blocked or an escalated state has a `blocked_reason`.
5. Only one open gate request per `topic_key`.
6. An item in an escalated state cannot be dispatched.
7. Every node has a project.

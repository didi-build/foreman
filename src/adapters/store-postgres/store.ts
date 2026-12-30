// The Postgres implementation of the core's Store (build plan M1.2). The only module with SQL
// for the factory schema (ADR 0104). It holds no business rules: guards, legal moves and
// counters live in the core.
import pg from "pg";

import { readClosures } from "./closures.ts";
import {
  StoreConflictError,
  type CounterKind,
  type Evidence,
  type Json,
  type ModelBillDay,
  type ServerUseDay,
  type Store,
  type StoreOps,
} from "../../core/store.ts";
import {
  json,
  toCurrentDecision,
  toEdge,
  toEvidence,
  toGateRequest,
  toGithubDelivery,
  toNode,
  toProject,
  toProjectSecretName,
  toRun,
  toRunToken,
  toModelEvalJob,
  toModelEvalResult,
  toScanRecord,
  toSetting,
  toSettingChange,
  toSpecVersion,
  toTransition,
} from "./rows.ts";
import { storableText } from "../../core/storable-text.ts";

type Queryable = Pick<pg.Pool | pg.PoolClient, "query">;

/** The advisory lock key for run admission. Any fixed number no other code uses. */
const RUN_ADMISSION_LOCK = 31060007;

/** Turns a unique-violation from Postgres into the core's conflict error; rethrows the rest. */
async function run<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const { code, constraint } = error as { code?: string; constraint?: string };
    if (code === "23505") {
      throw new StoreConflictError(
        constraint ?? "unique",
        `A uniqueness rule refused the write (${constraint ?? "unique"})`,
      );
    }
    throw error;
  }
}

const EVIDENCE_COLUMNS =
  "id, node_id, run_id, kind, ref, commit_sha, payload, recorded_by, recorded_at, supersedes_id";

const evidenceValues = (e: Evidence): unknown[] => [
  e.id,
  e.nodeId,
  e.runId,
  e.kind,
  e.ref,
  e.commitSha,
  json(e.payload),
  e.recordedBy,
  e.recordedAt,
  e.supersedesId,
];

/**
 * Each text parameter made storable (O-182): a text column refuses NUL. jsonb parameters are
 * already storable, through `json`.
 */
const storableValues = (values: unknown[]): unknown[] =>
  values.map((value) => (typeof value === "string" ? storableText(value) : value));

function ops(db: Queryable): StoreOps {
  const rows = async (text: string, values: unknown[] = []) =>
    run(
      async () =>
        (await db.query(text, storableValues(values))).rows as Record<
          string,
          unknown
        >[],
    );
  const one = async (text: string, values: unknown[] = []) =>
    (await rows(text, values))[0] ?? null;
  const exec = async (text: string, values: unknown[] = []) =>
    run(async () => (await db.query(text, storableValues(values))).rowCount ?? 0);

  return {
    async insertProject(p) {
      await exec(
        `insert into factory.projects (id, slug, name, repo, linear_project_id, gallery_path_override,
           privileged_paths_extra, prod_requires_approval, staging_url, deploy_target, object_storage,
           created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          p.id,
          p.slug,
          p.name,
          p.repo,
          p.linearProjectId,
          p.galleryPathOverride,
          json(p.privilegedPathsExtra),
          p.prodRequiresApproval,
          p.stagingUrl,
          p.deployTarget,
          p.objectStorage === true,
          p.createdAt,
        ],
      );
    },
    async getProject(id) {
      const r = await one("select * from factory.projects where id = $1", [id]);
      return r && toProject(r);
    },
    async getProjectBySlug(slug) {
      const r = await one("select * from factory.projects where slug = $1", [slug]);
      return r && toProject(r);
    },
    async listProjects() {
      return (await rows("select * from factory.projects order by slug")).map(
        toProject,
      );
    },
    async lockProject(id) {
      return (
        (await one("select id from factory.projects where id = $1 for update", [
          id,
        ])) !== null
      );
    },

    async insertNode(n) {
      await exec(
        `insert into factory.nodes (id, project_id, type, track, state, substate, owner_role, title, body,
           hold, agent_ready, stale, blocked_reason, state_since, linear_issue_id, linear_status_synced,
           version, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
        [
          n.id,
          n.projectId,
          n.type,
          n.track,
          n.state,
          n.substate,
          n.ownerRole,
          n.title,
          json(n.body),
          n.hold,
          n.agentReady,
          n.stale,
          n.blockedReason,
          n.stateSince,
          n.linearIssueId,
          n.linearStatusSynced,
          n.version,
          n.createdAt,
          n.updatedAt,
        ],
      );
    },
    async getNode(id) {
      const r = await one("select * from factory.nodes where id = $1", [id]);
      return r && toNode(r);
    },
    async getNodeForUpdate(id) {
      const r = await one("select * from factory.nodes where id = $1 for update", [id]);
      return r && toNode(r);
    },
    async listNodes(filter) {
      const result = await rows(
        `select * from factory.nodes
         where ($1::uuid is null or project_id = $1) and ($2::text is null or state = $2)
         order by created_at, id`,
        [filter.projectId ?? null, filter.state ?? null],
      );
      return result.map(toNode);
    },
    async changeNodeState(id, expectedVersion, c) {
      const changed = await exec(
        `update factory.nodes
         set state = $3, substate = $4, owner_role = $5, blocked_reason = $6, state_since = $7,
             updated_at = $8, version = version + 1
         where id = $1 and version = $2`,
        [
          id,
          expectedVersion,
          c.state,
          c.substate,
          c.ownerRole,
          c.blockedReason,
          c.stateSince,
          c.updatedAt,
        ],
      );
      return changed === 1;
    },
    async setNodeFlags(id, flags, updatedAt) {
      await exec(
        `update factory.nodes
         set hold = coalesce($2, hold), agent_ready = coalesce($3, agent_ready),
             stale = coalesce($4, stale), updated_at = $5
         where id = $1`,
        [
          id,
          flags.hold ?? null,
          flags.agentReady ?? null,
          flags.stale ?? null,
          updatedAt,
        ],
      );
    },

    async insertEdge(e) {
      await exec(
        "insert into factory.edges (id, from_node, to_node, type, created_at) values ($1, $2, $3, $4, $5)",
        [e.id, e.fromNode, e.toNode, e.type, e.createdAt],
      );
    },
    async listEdges(filter) {
      const result = await rows(
        `select * from factory.edges
         where ($1::uuid is null or from_node = $1) and ($2::uuid is null or to_node = $2)
           and ($3::text is null or type = $3)
         order by created_at, id`,
        [filter.fromNode ?? null, filter.toNode ?? null, filter.type ?? null],
      );
      return result.map(toEdge);
    },

    async insertSpecVersion(s) {
      // The same version may be loaded again; the first record stands (the table is append-only).
      await exec(
        `insert into factory.spec_versions (version, content_hash, loaded_at) values ($1, $2, $3)
         on conflict (version) do nothing`,
        [s.version, s.contentHash, s.loadedAt],
      );
    },
    async getSpecVersion(version) {
      const r = await one("select * from factory.spec_versions where version = $1", [
        version,
      ]);
      return r && toSpecVersion(r);
    },

    async insertTransition(t) {
      await exec(
        `insert into factory.transitions (id, node_id, from_state, to_state, from_substate, to_substate,
           trigger_kind, trigger_ref, actor_kind, actor_id, guard_result, evidence_ids, spec_version,
           mode, reason, at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          t.id,
          t.nodeId,
          t.fromState,
          t.toState,
          t.fromSubstate,
          t.toSubstate,
          t.triggerKind,
          t.triggerRef,
          t.actorKind,
          t.actorId,
          json(t.guardResult),
          t.evidenceIds,
          t.specVersion,
          t.mode,
          t.reason,
          t.at,
        ],
      );
    },
    async listTransitions(nodeId) {
      const result = await rows(
        "select * from factory.transitions where node_id = $1 order by at, id",
        [nodeId],
      );
      return result.map(toTransition);
    },

    async insertEvidence(e) {
      await exec(
        `insert into factory.evidence (${EVIDENCE_COLUMNS})
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        evidenceValues(e),
      );
    },
    async insertEvidenceOnce(e, ingestKey) {
      const inserted = await exec(
        `insert into factory.evidence (${EVIDENCE_COLUMNS}, ingest_key)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         on conflict (ingest_key) do nothing`,
        [...evidenceValues(e), ingestKey],
      );
      return inserted === 1;
    },
    async listEvidence(filter) {
      const result = await rows(
        `select * from factory.evidence
         where node_id = $1 and ($2::text is null or commit_sha = $2) and ($3::text is null or kind = $3)
         order by recorded_at, id`,
        [filter.nodeId, filter.commitSha ?? null, filter.kind ?? null],
      );
      return result.map(toEvidence);
    },

    async listDispatches(filter) {
      const result = await rows(
        `select node_id, repo, branch from (
           select distinct on (node_id) node_id, payload->>'repo' as repo, payload->>'branch' as branch
           from factory.evidence where kind = 'dispatch_record'
           order by node_id, recorded_at desc, id desc
         ) latest
         where repo = $1 and ($2::text is null or branch = $2)
         order by node_id`,
        [filter.repo, filter.branch ?? null],
      );
      return result.map((r) => ({
        nodeId: r.node_id as string,
        repo: r.repo as string,
        branch: r.branch as string,
      }));
    },

    async recordGithubDelivery(d) {
      const inserted = await exec(
        `insert into factory.github_deliveries (delivery_id, event_type, repository, received_at,
           outcome, reason)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (delivery_id) do nothing`,
        [d.deliveryId, d.eventType, d.repository, d.receivedAt, d.outcome, d.reason],
      );
      return inserted === 1;
    },
    async getGithubDelivery(deliveryId) {
      const r = await one(
        "select * from factory.github_deliveries where delivery_id = $1",
        [deliveryId],
      );
      return r && toGithubDelivery(r);
    },

    async insertDecision(d) {
      await exec(
        `insert into factory.decisions (id, project_id, node_id, kind, scope, text_verbatim, by_actor, recorded_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          d.id,
          d.projectId,
          d.nodeId,
          d.kind,
          json(d.scope),
          d.textVerbatim,
          d.byActor,
          d.recordedAt,
        ],
      );
    },
    async insertDecisionEvent(e) {
      await exec(
        `insert into factory.decision_events (id, decision_id, kind, by_decision_id, reason, recorded_by, recorded_at)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          e.id,
          e.decisionId,
          e.kind,
          e.byDecisionId,
          e.reason,
          e.recordedBy,
          e.recordedAt,
        ],
      );
    },
    async getDecision(id) {
      const r = await one("select * from factory.decisions_current where id = $1", [
        id,
      ]);
      return r && toCurrentDecision(r);
    },
    async listDecisionsForNode(nodeId) {
      const result = await rows(
        `select * from factory.decisions_current
         where node_id = $1
            or id in (select decision_id from factory.node_decisions where node_id = $1)
         order by recorded_at, id`,
        [nodeId],
      );
      return result.map(toCurrentDecision);
    },
    async listDecisionsRecordedOn(nodeId) {
      const result = await rows(
        `select * from factory.decisions_current where node_id = $1
         order by recorded_at, id`,
        [nodeId],
      );
      return result.map(toCurrentDecision);
    },
    async listProjectDecisions(filter) {
      // `node_id is distinct from` keeps the decisions recorded on no node.
      const where = `project_id = $1 and ($2::text is null or status = $2)
         and ($3::uuid is null or node_id is distinct from $3)`;
      const values = [
        filter.projectId,
        filter.status ?? null,
        filter.notRecordedOn ?? null,
      ];
      const counted = await one(
        `select count(*)::int as n from factory.decisions_current where ${where}`,
        values,
      );
      const result = await rows(
        `select * from factory.decisions_current where ${where}
         order by recorded_at desc, id desc limit $4`,
        [...values, filter.limit],
      );
      return {
        decisions: result.map(toCurrentDecision),
        total: Number(counted?.n ?? 0),
      };
    },
    async linkNodeToDecision(nodeId, decisionId) {
      await exec(
        `insert into factory.node_decisions (node_id, decision_id) values ($1, $2)
         on conflict do nothing`,
        [nodeId, decisionId],
      );
    },
    async listNodesForDecision(decisionId) {
      const result = await rows(
        "select node_id from factory.node_decisions where decision_id = $1 order by node_id",
        [decisionId],
      );
      return result.map((r) => r.node_id as string);
    },

    async insertGateRequest(g) {
      await exec(
        `insert into factory.gate_requests (id, project_id, node_id, topic_key, kind, owner, blocking, payload,
           approval_url, status, decision_id, superseded_by, created_at, answered_at, last_notified_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          g.id,
          g.projectId,
          g.nodeId,
          g.topicKey,
          g.kind,
          g.owner,
          g.blocking,
          json(g.payload),
          g.approvalUrl,
          g.status,
          g.decisionId,
          g.supersededBy,
          g.createdAt,
          g.answeredAt,
          g.lastNotifiedAt,
        ],
      );
    },
    async getGateRequest(id) {
      const r = await one("select * from factory.gate_requests where id = $1", [id]);
      return r && toGateRequest(r);
    },
    async findOpenGateRequest(projectId, topicKey) {
      const r = await one(
        "select * from factory.gate_requests where project_id = $1 and topic_key = $2 and status = 'open'",
        [projectId, topicKey],
      );
      return r && toGateRequest(r);
    },
    async listOpenGateRequests(projectId) {
      const result = await rows(
        "select * from factory.gate_requests where project_id = $1 and status = 'open' order by created_at, id",
        [projectId],
      );
      return result.map(toGateRequest);
    },
    async listGateRequests(projectId, topicKey) {
      const result = await rows(
        "select * from factory.gate_requests where project_id = $1 and topic_key = $2 order by created_at, id",
        [projectId, topicKey],
      );
      return result.map(toGateRequest);
    },
    async listGateRequestsByTopic(topicKey, match) {
      // No index: the table is small, and only the runner's documentation site requests read
      // it this way (ADR 0119 slice 4c).
      const result = await rows(
        match?.prefix
          ? "select * from factory.gate_requests where starts_with(topic_key, $1) order by created_at, id"
          : "select * from factory.gate_requests where topic_key = $1 order by created_at, id",
        [topicKey],
      );
      return result.map(toGateRequest);
    },
    async listGateRequestsForNode(nodeId) {
      const result = await rows(
        "select * from factory.gate_requests where node_id = $1 order by created_at, id",
        [nodeId],
      );
      return result.map(toGateRequest);
    },
    async closeGateRequest(id, close) {
      const changed = await exec(
        `update factory.gate_requests
         set status = $2, decision_id = $3, superseded_by = $4,
             answered_at = case when $2 = 'answered' then $5::timestamptz else answered_at end
         where id = $1 and status = 'open'`,
        [
          id,
          close.status,
          close.status === "answered" ? close.decisionId : null,
          close.status === "superseded" ? close.supersededBy : null,
          close.at,
        ],
      );
      return changed === 1;
    },

    async markGateRequestNotified(id, at) {
      const changed = await exec(
        `update factory.gate_requests set last_notified_at = $2
         where id = $1 and status = 'open' and last_notified_at is null`,
        [id, at],
      );
      return changed === 1;
    },

    async insertRun(r) {
      await exec(
        `insert into factory.runs (id, project_id, node_id, bot, agent_id, runtime, model, head_sha, pr_number,
           bot_version, started_at, ended_at, outcome, turns, minutes, cost_usd, tokens, budget, parent_run_id,
           transcript_ref, usage_exhausted_cause, retry_after_seconds, task_type, provider, model_family,
           service_tier_requested, service_tier_served, routing_policy_version, model_catalog_version,
           capacity_retries, capacity_wait_seconds, first_token_ms, reported_cost_usd, model_price,
           question_topic)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21,
           $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35)`,
        [
          r.id,
          r.projectId,
          r.nodeId,
          r.bot,
          r.agentId,
          r.runtime,
          r.model,
          r.headSha,
          r.prNumber,
          r.botVersion,
          r.startedAt,
          r.endedAt,
          r.outcome,
          r.turns,
          r.minutes,
          r.costUsd,
          r.tokens === null ? null : json(r.tokens),
          json(r.budget),
          r.parentRunId,
          r.transcriptRef,
          r.usageExhaustedCause,
          r.retryAfterSeconds,
          r.taskType,
          r.provider,
          r.modelFamily,
          r.serviceTierRequested,
          r.serviceTierServed,
          r.routingPolicyVersion,
          r.modelCatalogVersion,
          r.capacityRetries,
          r.capacityWaitSeconds,
          r.firstTokenMs,
          r.reportedCostUsd,
          r.modelPrice === null ? null : json(r.modelPrice as unknown as Json),
          r.questionTopic,
        ],
      );
    },
    async getRun(id) {
      const r = await one("select * from factory.runs where id = $1", [id]);
      return r && toRun(r);
    },
    async listRuns(filter) {
      const result = await rows(
        "select * from factory.runs where node_id = $1 order by started_at, id",
        [filter.nodeId],
      );
      return result.map(toRun);
    },
    async listActiveRuns() {
      const result = await rows(
        "select * from factory.runs where ended_at is null order by started_at, id",
      );
      return result.map(toRun);
    },
    async lockRunAdmission() {
      // One transaction-scoped advisory lock for all admission. The cluster limit counts every
      // project's runs, so a narrower lock (the node row, or one per project) would let two
      // dispatches in different projects both take the last cluster slot.
      await exec("select pg_advisory_xact_lock($1)", [RUN_ADMISSION_LOCK]);
    },
    async insertRunToken(t) {
      await exec(
        `insert into factory.run_tokens (token_hash, run_id, role, project_id, expires_at, revoked_at)
         values ($1, $2, $3, $4, $5, $6)`,
        [t.tokenHash, t.runId, t.role, t.projectId, t.expiresAt, t.revokedAt],
      );
    },
    async getRunToken(tokenHash) {
      const r = await one("select * from factory.run_tokens where token_hash = $1", [
        tokenHash,
      ]);
      return r && toRunToken(r);
    },
    async revokeRunToken(runId, at) {
      const changed = await exec(
        `update factory.run_tokens set revoked_at = $2
         where run_id = $1 and revoked_at is null`,
        [runId, at],
      );
      return changed === 1;
    },
    async setRunHandle(id, handle) {
      const changed = await exec(
        `update factory.runs set handle = $2
         where id = $1 and ended_at is null and handle is null`,
        [id, json(handle)],
      );
      return changed === 1;
    },
    async getRunHandle(id) {
      const r = await one("select handle from factory.runs where id = $1", [id]);
      return (r?.handle as Json | null | undefined) ?? null;
    },
    async endRun(id, end) {
      const changed = await exec(
        `update factory.runs
         set ended_at = $2, outcome = $3, turns = $4, minutes = $5, cost_usd = $6, tokens = $7,
             transcript_ref = $8, usage_exhausted_cause = $9, retry_after_seconds = $10,
             service_tier_served = $11, capacity_retries = $12, capacity_wait_seconds = $13,
             first_token_ms = $14, reported_cost_usd = $15
         where id = $1 and ended_at is null`,
        [
          id,
          end.endedAt,
          end.outcome,
          end.turns,
          end.minutes,
          end.costUsd,
          end.tokens === null ? null : json(end.tokens),
          end.transcriptRef,
          end.usageExhaustedCause,
          end.retryAfterSeconds,
          end.serviceTierServed,
          end.capacityRetries,
          end.capacityWaitSeconds,
          end.firstTokenMs,
          end.reportedCostUsd,
        ],
      );
      return changed === 1;
    },

    async getCounter(nodeId, kind: CounterKind) {
      const r = await one(
        "select count from factory.counters where node_id = $1 and kind = $2",
        [nodeId, kind],
      );
      return r ? (r.count as number) : 0;
    },
    async setCounter(nodeId, kind, count, at) {
      await exec(
        `insert into factory.counters (node_id, kind, count, updated_at) values ($1, $2, $3, $4)
         on conflict (node_id, kind) do update set count = excluded.count, updated_at = excluded.updated_at`,
        [nodeId, kind, count, at],
      );
    },

    async getSetting(key) {
      const r = await one("select * from factory.settings where key = $1", [key]);
      return r && toSetting(r);
    },
    async setSetting(s) {
      await exec(
        `insert into factory.settings (key, value, updated_by, updated_at) values ($1, $2, $3, $4)
         on conflict (key) do update
           set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        [s.key, json(s.value), s.updatedBy, s.updatedAt],
      );
    },
    async lockSetting(key) {
      // The runner's update grant on settings (migration 0001) covers the row lock.
      const locked = await rows(
        "select key from factory.settings where key = $1 for update",
        [key],
      );
      return locked.length === 1;
    },
    async listSettingChanges(key) {
      const result = await rows(
        "select key, old_value, new_value, changed_by, changed_at from factory.settings_log where key = $1 order by id",
        [key],
      );
      return result.map(toSettingChange);
    },

    async insertDecisionPointRecord(d) {
      await exec(
        `insert into factory.decision_point_records (id, project_id, node_id, decision_point, decider_id,
           input_hash, output, confidence, recorded_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          d.id,
          d.projectId,
          d.nodeId,
          d.decisionPoint,
          d.deciderId,
          d.inputHash,
          json(d.output),
          d.confidence,
          d.recordedAt,
        ],
      );
    },
    async insertDecisionPointOutcome(o) {
      await exec(
        `insert into factory.decision_point_outcomes (id, record_id, outcome, recorded_by, recorded_at)
         values ($1, $2, $3, $4, $5)`,
        [o.id, o.recordId, json(o.outcome), o.recordedBy, o.recordedAt],
      );
    },

    async insertScan(scan) {
      await exec(
        `insert into factory.scans (id, project_id, commit_sha, outcome, summary, recorded_by, recorded_at)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          scan.id,
          scan.projectId,
          scan.commitSha,
          scan.outcome,
          json(scan.summary),
          scan.recordedBy,
          scan.recordedAt,
        ],
      );
    },
    async getLatestScan(projectId, outcome) {
      const r = await one(
        `select * from factory.scans where project_id = $1
         and ($2::text is null or outcome = $2)
         order by recorded_at desc, id desc limit 1`,
        [projectId, outcome ?? null],
      );
      return r && toScanRecord(r);
    },

    async insertDailyReport(report) {
      await exec(
        `insert into factory.daily_checks (id, made_at, moved_forward, waiting_for_didi,
           blocking_for_didi, longest_wait_minutes, spent_usd, scans, scans_failed, scan_findings,
           scan_new_ideas)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          report.id,
          report.madeAt,
          report.movedForward,
          report.waitingForDidi,
          report.blockingForDidi,
          report.longestWaitMinutes,
          report.spentUsd,
          report.scans,
          report.scansFailed,
          report.scanFindings,
          report.scanNewIdeas,
        ],
      );
    },
    async saveModelBillDay(bill) {
      await exec(
        `insert into factory.model_bill_days (provider, day, models, read_at)
         values ($1, $2, $3, $4)
         on conflict (provider, day)
           do update set models = excluded.models, read_at = excluded.read_at`,
        [bill.provider, bill.day, JSON.stringify(bill.models), bill.readAt],
      );
    },
    async listModelBillDays(provider, since) {
      return (
        await rows(
          `select provider, to_char(day, 'YYYY-MM-DD') as day, models, read_at as "readAt"
         from factory.model_bill_days where provider = $1 and day >= $2 order by day`,
          [provider, since],
        )
      ).map((r) => r as unknown as ModelBillDay);
    },
    async saveHostingBill(bill) {
      await exec(
        `insert into factory.hosting_bills
           (provider, month, usd, tax_usd, billed_through, read_at)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (provider, month)
           do update set usd = excluded.usd, tax_usd = excluded.tax_usd,
             billed_through = excluded.billed_through, read_at = excluded.read_at`,
        [
          bill.provider,
          bill.month,
          bill.usd,
          bill.taxUsd,
          bill.billedThrough,
          bill.readAt,
        ],
      );
    },
    async saveServerUseDay(use) {
      await exec(
        `insert into factory.server_use_days (server, day, steps, hosts, read_at)
         values ($1, $2, $3, $4, $5)
         on conflict (server, day)
           do update set steps = excluded.steps, hosts = excluded.hosts,
             read_at = excluded.read_at`,
        [use.server, use.day, JSON.stringify(use.steps), use.hosts, use.readAt],
      );
    },
    async listServerUseDays(since) {
      return (
        await rows(
          `select server, to_char(day, 'YYYY-MM-DD') as day, steps, hosts, read_at as "readAt"
         from factory.server_use_days where day >= $1 order by factory.server_use_days.day, server`,
          [since],
        )
      ).map((r) => r as unknown as ServerUseDay);
    },

    async saveProjectHealth(health) {
      await exec(
        `insert into factory.project_health
           (project_id, main_passes, pull_requests, security_holes, code_findings, read_at)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (project_id)
           do update set main_passes = excluded.main_passes,
             pull_requests = excluded.pull_requests, security_holes = excluded.security_holes,
             code_findings = excluded.code_findings, read_at = excluded.read_at`,
        [
          health.projectId,
          health.mainPasses,
          JSON.stringify(health.pullRequests),
          health.securityHoles,
          health.codeFindings,
          health.readAt,
        ],
      );
    },

    async insertModelEvalJob(job) {
      if (job.end !== null) throw new Error("a model eval job starts with no end");
      await exec(
        `insert into factory.model_eval_jobs (id, week_start, started_at, deadline_at, baseline,
           cap_usd, spent_before_usd, plan, recorded_by)
         values ($1, $2::date, $3, $4, $5, $6, $7, $8, $9)`,
        [
          job.id,
          job.weekStart,
          job.startedAt,
          job.deadlineAt,
          job.baseline,
          job.capUsd,
          job.spentBeforeUsd,
          json(job.plan),
          job.recordedBy,
        ],
      );
    },
    async endModelEvalJob(id, end) {
      const changed = await exec(
        `update factory.model_eval_jobs
           set ended_at = $2, outcome = $3, reason = $4, detail = $5, spent_usd = $6
         where id = $1 and ended_at is null`,
        [id, end.endedAt, end.outcome, end.reason, end.detail, end.spentUsd],
      );
      return changed === 1;
    },
    async listModelEvalJobs({ sinceWeek, open }) {
      return (
        await rows(
          `select *, week_start::text as week_start_text from factory.model_eval_jobs
           where week_start >= $1::date or ($2 and ended_at is null)
           order by started_at, id`,
          [sinceWeek, open === true],
        )
      ).map(toModelEvalJob);
    },
    async insertModelEvalResult(r) {
      await exec(
        `insert into factory.model_eval_results (id, job_id, seq, case_id, case_version, role,
           model, provider, tier, baseline, outcome, reason, turns, tokens, cost_usd,
           service_tier_served, minutes, provider_error, facts, rejection, recorded_by,
           recorded_at, case_set)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17,
           $18, $19, $20, $21, $22, $23)`,
        [
          r.id,
          r.jobId,
          r.seq,
          r.caseId,
          r.caseVersion,
          r.role,
          r.model,
          r.provider,
          r.tier,
          r.baseline,
          r.outcome,
          r.reason,
          r.turns,
          json(r.tokens),
          r.costUsd,
          r.serviceTierServed,
          r.minutes,
          r.providerError === null ? null : json(r.providerError),
          r.facts === null ? null : json(r.facts),
          r.rejection,
          r.recordedBy,
          r.recordedAt,
          r.caseSet,
        ],
      );
    },
    async listModelEvalResults(jobIds) {
      if (jobIds.length === 0) return [];
      return (
        await rows(
          `select r.* from factory.model_eval_results r
           join unnest($1::uuid[]) with ordinality as j (id, n) on j.id = r.job_id
           order by j.n, r.seq`,
          [jobIds],
        )
      ).map(toModelEvalResult);
    },

    async insertProjectSecretName(r) {
      await exec(
        `insert into factory.project_secret_names (id, project_id, name, set_at, windmill_run_id,
           recorded_by)
         values ($1, $2, $3, $4, $5, $6)`,
        [r.id, r.projectId, r.name, r.setAt, r.windmillRunId, r.recordedBy],
      );
    },
    async listProjectSecretNames(projectId) {
      return (
        await rows(
          `select * from factory.project_secret_names where project_id = $1
           order by set_at, id`,
          [projectId],
        )
      ).map(toProjectSecretName);
    },

    listClosures: () => readClosures(rows),
  };
}

/** A Store over a connection pool. The caller owns the pool and ends it. */
export function createPostgresStore(pool: pg.Pool): Store {
  return {
    ...ops(pool),
    async transaction(work) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const result = await work(ops(client));
        await client.query("commit");
        return result;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

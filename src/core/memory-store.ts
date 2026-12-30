// An in-memory Store with the same uniqueness rules and version check as the factory schema
// (ADR 0104). For unit tests now and the dry run later (M2.5). Every operation, and every
// transaction as a whole, runs one at a time; a transaction works on a copy and commits it only
// if it finishes, so rollback and the version check behave like Postgres.
import { isProductSecretName } from "./deploy-target.ts";
import {
  StoreConflictError,
  type Closure,
  type CounterKind,
  type CurrentDecision,
  type Decision,
  type DecisionEvent,
  type DecisionPointOutcome,
  type DecisionPointRecord,
  type Edge,
  type Dispatch,
  type Evidence,
  type GateRequest,
  type GithubDelivery,
  type HostingBill,
  type Json,
  type ModelBillDay,
  type ModelEvalJob,
  type ModelEvalResult,
  type Node,
  type Project,
  type ProjectHealth,
  type ProjectSecretName,
  type Run,
  type RunToken,
  type DailyReportRecord,
  type ScanRecord,
  type ServerUseDay,
  type Setting,
  type SettingChange,
  type SpecVersion,
  type Store,
  type StoreOps,
  type Transition,
} from "./store.ts";

interface State {
  projects: Map<string, Project>;
  nodes: Map<string, Node>;
  edges: Map<string, Edge>;
  specVersions: Map<string, SpecVersion>;
  transitions: Map<string, Transition>;
  evidence: Map<string, Evidence>;
  /** `evidence.ingest_key`: key to evidence id. */
  ingestKeys: Map<string, string>;
  githubDeliveries: Map<string, GithubDelivery>;
  decisions: Map<string, Decision>;
  decisionEvents: Map<string, DecisionEvent>;
  nodeDecisions: Set<string>;
  gateRequests: Map<string, GateRequest>;
  runs: Map<string, Run>;
  runTokens: Map<string, RunToken>;
  /** `runs.handle`, by run id. */
  runHandles: Map<string, Json>;
  counters: Map<string, number>;
  settings: Map<string, Setting>;
  /** `settings_log`: every setting write, oldest first, as the settings trigger logs it. */
  settingsLog: SettingChange[];
  decisionPointRecords: Map<string, DecisionPointRecord>;
  decisionPointOutcomes: Map<string, DecisionPointOutcome>;
  scans: Map<string, ScanRecord>;
  dailyReports: Map<string, DailyReportRecord>;
  /** By provider and day. */
  modelBillDays: Map<string, ModelBillDay>;
  /** By provider and month. */
  hostingBills: Map<string, HostingBill>;
  /** By server and day. */
  serverUseDays: Map<string, ServerUseDay>;
  projectHealth: Map<string, ProjectHealth>;
  modelEvalJobs: Map<string, ModelEvalJob>;
  modelEvalResults: Map<string, ModelEvalResult>;
  projectSecretNames: Map<string, ProjectSecretName>;
  closures: readonly Closure[];
}

const emptyState = (closures: readonly Closure[]): State => ({
  projects: new Map(),
  nodes: new Map(),
  edges: new Map(),
  specVersions: new Map(),
  transitions: new Map(),
  evidence: new Map(),
  ingestKeys: new Map(),
  githubDeliveries: new Map(),
  decisions: new Map(),
  decisionEvents: new Map(),
  nodeDecisions: new Set(),
  gateRequests: new Map(),
  runs: new Map(),
  runTokens: new Map(),
  runHandles: new Map(),
  counters: new Map(),
  settings: new Map(),
  settingsLog: [],
  decisionPointRecords: new Map(),
  decisionPointOutcomes: new Map(),
  scans: new Map(),
  dailyReports: new Map(),
  modelBillDays: new Map(),
  hostingBills: new Map(),
  serverUseDays: new Map(),
  projectHealth: new Map(),
  modelEvalJobs: new Map(),
  modelEvalResults: new Map(),
  projectSecretNames: new Map(),
  closures,
});

/** Copies on the way in and out, so callers can never change stored rows by reference. */
const copy = <T>(value: T): T => structuredClone(value);

function insertUnique<T>(
  map: Map<string, T>,
  key: string,
  value: T,
  constraint: string,
): void {
  if (map.has(key))
    throw new StoreConflictError(constraint, `Duplicate key (${constraint})`);
  map.set(key, copy(value));
}

const byTimeThenId =
  <T extends { id: string }>(time: (row: T) => Date) =>
  (a: T, b: T): number =>
    time(a).getTime() - time(b).getTime() || a.id.localeCompare(b.id);

function ops(state: State): StoreOps {
  async function insertEvidence(e: Evidence): Promise<void> {
    if (e.kind === "qa_verdict") {
      for (const existing of state.evidence.values()) {
        if (existing.kind === "qa_verdict" && existing.runId === e.runId) {
          throw new StoreConflictError(
            "evidence_one_verdict_per_run",
            "One QA verdict per run",
          );
        }
      }
    }
    insertUnique(state.evidence, e.id, e, "evidence_pkey");
  }

  /** A decision with its status from its event, as the `decisions_current` view gives it. */
  function current(decision: Decision): CurrentDecision {
    const event = [...state.decisionEvents.values()].find(
      (e) => e.decisionId === decision.id,
    );
    return {
      ...copy(decision),
      status: event?.kind ?? "active",
      replacedById: event?.byDecisionId ?? null,
      statusChangedAt: event ? copy(event.recordedAt) : null,
    };
  }

  async function decisionsForNode(nodeId: string): Promise<CurrentDecision[]> {
    const linked = new Set(
      [...state.nodeDecisions]
        .map((key) => key.split("|") as [string, string])
        .filter(([n]) => n === nodeId)
        .map(([, d]) => d),
    );
    return [...state.decisions.values()]
      .filter((d) => d.nodeId === nodeId || linked.has(d.id))
      .sort(byTimeThenId<Decision>((d) => d.recordedAt))
      .map(current);
  }

  return {
    async insertProject(p) {
      for (const existing of state.projects.values()) {
        if (existing.slug === p.slug)
          throw new StoreConflictError("projects_slug_key", "Duplicate slug");
      }
      insertUnique(state.projects, p.id, p, "projects_pkey");
    },
    async getProject(id) {
      return copy(state.projects.get(id) ?? null);
    },
    async getProjectBySlug(slug) {
      return copy([...state.projects.values()].find((p) => p.slug === slug) ?? null);
    },
    async listProjects() {
      return [...state.projects.values()]
        .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
        .map(copy);
    },
    // Every transaction here already runs alone, so there is nothing to lock.
    async lockProject(id) {
      return state.projects.has(id);
    },

    async insertNode(n) {
      insertUnique(state.nodes, n.id, n, "nodes_pkey");
    },
    async getNode(id) {
      return copy(state.nodes.get(id) ?? null);
    },
    async getNodeForUpdate(id) {
      return copy(state.nodes.get(id) ?? null);
    },
    async listNodes(filter) {
      return [...state.nodes.values()]
        .filter(
          (n) =>
            (filter.projectId === undefined || n.projectId === filter.projectId) &&
            (filter.state === undefined || n.state === filter.state),
        )
        .sort(byTimeThenId<Node>((n) => n.createdAt))
        .map(copy);
    },
    async changeNodeState(id, expectedVersion, change) {
      const node = state.nodes.get(id);
      if (!node || node.version !== expectedVersion) return false;
      state.nodes.set(id, { ...node, ...copy(change), version: node.version + 1 });
      return true;
    },
    async setNodeFlags(id, flags, updatedAt) {
      const node = state.nodes.get(id);
      if (node) state.nodes.set(id, { ...node, ...flags, updatedAt });
    },

    async insertEdge(e) {
      for (const existing of state.edges.values()) {
        if (
          existing.fromNode === e.fromNode &&
          existing.toNode === e.toNode &&
          existing.type === e.type
        ) {
          throw new StoreConflictError(
            "edges_from_node_to_node_type_key",
            "Duplicate edge",
          );
        }
      }
      insertUnique(state.edges, e.id, e, "edges_pkey");
    },
    async listEdges(filter) {
      return [...state.edges.values()]
        .filter(
          (e) =>
            (filter.fromNode === undefined || e.fromNode === filter.fromNode) &&
            (filter.toNode === undefined || e.toNode === filter.toNode) &&
            (filter.type === undefined || e.type === filter.type),
        )
        .sort(byTimeThenId<Edge>((e) => e.createdAt))
        .map(copy);
    },

    async insertSpecVersion(s) {
      if (!state.specVersions.has(s.version))
        state.specVersions.set(s.version, copy(s));
    },
    async getSpecVersion(version) {
      return copy(state.specVersions.get(version) ?? null);
    },

    async insertTransition(t) {
      insertUnique(state.transitions, t.id, t, "transitions_pkey");
    },
    async listTransitions(nodeId) {
      return [...state.transitions.values()]
        .filter((t) => t.nodeId === nodeId)
        .sort(byTimeThenId<Transition>((t) => t.at))
        .map(copy);
    },

    insertEvidence,
    async insertEvidenceOnce(e, ingestKey) {
      if (state.ingestKeys.has(ingestKey)) return false;
      await insertEvidence(e);
      state.ingestKeys.set(ingestKey, e.id);
      return true;
    },
    async listEvidence(filter) {
      return [...state.evidence.values()]
        .filter(
          (e) =>
            e.nodeId === filter.nodeId &&
            (filter.commitSha === undefined || e.commitSha === filter.commitSha) &&
            (filter.kind === undefined || e.kind === filter.kind),
        )
        .sort(byTimeThenId<Evidence>((e) => e.recordedAt))
        .map(copy);
    },

    async listDispatches(filter) {
      const latest = new Map<string, Evidence>();
      for (const e of [...state.evidence.values()].sort(
        byTimeThenId<Evidence>((e) => e.recordedAt),
      )) {
        if (e.kind === "dispatch_record") latest.set(e.nodeId, e);
      }
      const dispatches: Dispatch[] = [];
      for (const e of latest.values()) {
        const p = e.payload as Record<string, unknown> | null;
        if (
          p !== null &&
          typeof p === "object" &&
          typeof p.repo === "string" &&
          typeof p.branch === "string" &&
          p.repo === filter.repo &&
          (filter.branch === undefined || p.branch === filter.branch)
        ) {
          dispatches.push({ nodeId: e.nodeId, repo: p.repo, branch: p.branch });
        }
      }
      return dispatches.sort((a, b) => a.nodeId.localeCompare(b.nodeId));
    },

    async recordGithubDelivery(d) {
      if (state.githubDeliveries.has(d.deliveryId)) return false;
      state.githubDeliveries.set(d.deliveryId, copy(d));
      return true;
    },
    async getGithubDelivery(deliveryId) {
      return copy(state.githubDeliveries.get(deliveryId) ?? null);
    },

    async insertDecision(d) {
      insertUnique(state.decisions, d.id, d, "decisions_pkey");
    },
    async insertDecisionEvent(e) {
      for (const existing of state.decisionEvents.values()) {
        if (existing.decisionId === e.decisionId) {
          throw new StoreConflictError(
            "decision_events_decision_id_key",
            "One event per decision",
          );
        }
      }
      insertUnique(state.decisionEvents, e.id, e, "decision_events_pkey");
    },
    async getDecision(id) {
      const decision = state.decisions.get(id);
      return decision ? current(decision) : null;
    },
    async linkNodeToDecision(nodeId, decisionId) {
      state.nodeDecisions.add(`${nodeId}|${decisionId}`);
    },
    listDecisionsForNode: decisionsForNode,
    async listDecisionsRecordedOn(nodeId) {
      return (await decisionsForNode(nodeId)).filter((d) => d.nodeId === nodeId);
    },
    async listProjectDecisions(filter) {
      const matching = [...state.decisions.values()]
        .filter(
          (d) =>
            d.projectId === filter.projectId &&
            (filter.notRecordedOn === undefined || d.nodeId !== filter.notRecordedOn),
        )
        .map(current)
        .filter((d) => filter.status === undefined || d.status === filter.status)
        .sort(byTimeThenId<CurrentDecision>((d) => d.recordedAt))
        .reverse();
      return {
        decisions: matching.slice(0, Math.max(0, filter.limit)),
        total: matching.length,
      };
    },
    async listNodesForDecision(decisionId) {
      return [...state.nodeDecisions]
        .map((key) => key.split("|") as [string, string])
        .filter(([, d]) => d === decisionId)
        .map(([n]) => n)
        .sort();
    },

    async insertGateRequest(g) {
      if (g.status === "open") {
        for (const existing of state.gateRequests.values()) {
          if (
            existing.status === "open" &&
            existing.projectId === g.projectId &&
            existing.topicKey === g.topicKey
          ) {
            throw new StoreConflictError(
              "gate_requests_one_open_per_topic",
              "One open request per topic",
            );
          }
        }
      }
      insertUnique(state.gateRequests, g.id, g, "gate_requests_pkey");
    },
    async getGateRequest(id) {
      return copy(state.gateRequests.get(id) ?? null);
    },
    async findOpenGateRequest(projectId, topicKey) {
      const found = [...state.gateRequests.values()].find(
        (g) =>
          g.status === "open" && g.projectId === projectId && g.topicKey === topicKey,
      );
      return copy(found ?? null);
    },
    async listOpenGateRequests(projectId) {
      return [...state.gateRequests.values()]
        .filter((g) => g.status === "open" && g.projectId === projectId)
        .sort(byTimeThenId<GateRequest>((g) => g.createdAt))
        .map(copy);
    },
    async listGateRequests(projectId, topicKey) {
      return [...state.gateRequests.values()]
        .filter((g) => g.projectId === projectId && g.topicKey === topicKey)
        .sort(byTimeThenId<GateRequest>((g) => g.createdAt))
        .map(copy);
    },
    async listGateRequestsByTopic(topicKey, match) {
      return [...state.gateRequests.values()]
        .filter((g) =>
          match?.prefix ? g.topicKey.startsWith(topicKey) : g.topicKey === topicKey,
        )
        .sort(byTimeThenId<GateRequest>((g) => g.createdAt))
        .map(copy);
    },
    async listGateRequestsForNode(nodeId) {
      return [...state.gateRequests.values()]
        .filter((g) => g.nodeId === nodeId)
        .sort(byTimeThenId<GateRequest>((g) => g.createdAt))
        .map(copy);
    },
    async closeGateRequest(id, close) {
      const request = state.gateRequests.get(id);
      if (!request || request.status !== "open") return false;
      state.gateRequests.set(id, {
        ...request,
        status: close.status,
        decisionId: close.status === "answered" ? close.decisionId : null,
        supersededBy: close.status === "superseded" ? close.supersededBy : null,
        answeredAt: close.status === "answered" ? copy(close.at) : request.answeredAt,
      });
      return true;
    },

    async markGateRequestNotified(id, at) {
      const request = state.gateRequests.get(id);
      if (!request || request.status !== "open" || request.lastNotifiedAt !== null) {
        return false;
      }
      state.gateRequests.set(id, { ...request, lastNotifiedAt: copy(at) });
      return true;
    },

    async insertRun(r) {
      insertUnique(state.runs, r.id, r, "runs_pkey");
    },
    async getRun(id) {
      return copy(state.runs.get(id) ?? null);
    },
    async listRuns(filter) {
      return [...state.runs.values()]
        .filter((r) => r.nodeId === filter.nodeId)
        .sort(byTimeThenId<Run>((r) => r.startedAt))
        .map(copy);
    },
    async listActiveRuns() {
      return [...state.runs.values()]
        .filter((r) => r.endedAt === null)
        .sort(byTimeThenId<Run>((r) => r.startedAt))
        .map(copy);
    },
    // Every transaction here already runs alone, so there is nothing to lock.
    async lockRunAdmission() {},
    async insertRunToken(t) {
      for (const existing of state.runTokens.values()) {
        if (existing.runId === t.runId)
          throw new StoreConflictError("run_tokens_run_id_key", "One token per run");
      }
      insertUnique(state.runTokens, t.tokenHash, t, "run_tokens_pkey");
    },
    async getRunToken(tokenHash) {
      return copy(state.runTokens.get(tokenHash) ?? null);
    },
    async revokeRunToken(runId, at) {
      for (const [hash, token] of state.runTokens) {
        if (token.runId !== runId || token.revokedAt !== null) continue;
        state.runTokens.set(hash, { ...token, revokedAt: copy(at) });
        return true;
      }
      return false;
    },
    async endRun(id, end) {
      const run = state.runs.get(id);
      if (!run || run.endedAt !== null) return false;
      state.runs.set(id, { ...run, ...copy(end) });
      return true;
    },
    async setRunHandle(id, handle) {
      const run = state.runs.get(id);
      if (!run || run.endedAt !== null || state.runHandles.has(id)) return false;
      state.runHandles.set(id, copy(handle));
      return true;
    },
    async getRunHandle(id) {
      return copy(state.runHandles.get(id) ?? null);
    },

    async getCounter(nodeId, kind: CounterKind) {
      return state.counters.get(`${nodeId}|${kind}`) ?? 0;
    },
    async setCounter(nodeId, kind, count) {
      if (count < 0) throw new Error("A counter never goes below 0");
      state.counters.set(`${nodeId}|${kind}`, count);
    },

    async getSetting(key) {
      return copy(state.settings.get(key) ?? null);
    },
    async setSetting(s) {
      // The settings trigger logs every insert and update (migration 0001).
      const before = state.settings.get(s.key);
      state.settingsLog.push(
        copy({
          key: s.key,
          oldValue: before === undefined ? null : before.value,
          newValue: s.value,
          changedBy: s.updatedBy,
          changedAt: s.updatedAt,
        }),
      );
      state.settings.set(s.key, copy(s));
    },
    // Every transaction here already runs alone, so there is nothing to lock.
    async lockSetting(key) {
      return state.settings.has(key);
    },
    async listSettingChanges(key) {
      return state.settingsLog.filter((c) => c.key === key).map(copy);
    },

    async insertDecisionPointRecord(r) {
      insertUnique(state.decisionPointRecords, r.id, r, "decision_point_records_pkey");
    },
    async insertDecisionPointOutcome(o) {
      for (const existing of state.decisionPointOutcomes.values()) {
        if (existing.recordId === o.recordId) {
          throw new StoreConflictError(
            "decision_point_outcomes_record_id_key",
            "One outcome per record",
          );
        }
      }
      insertUnique(
        state.decisionPointOutcomes,
        o.id,
        o,
        "decision_point_outcomes_pkey",
      );
    },

    async insertScan(scan) {
      if (!state.projects.has(scan.projectId)) {
        throw new Error("scans.project_id must name a project");
      }
      insertUnique(state.scans, scan.id, scan, "scans_pkey");
    },
    async getLatestScan(projectId, outcome) {
      const scans = [...state.scans.values()]
        .filter(
          (scan) =>
            scan.projectId === projectId &&
            (outcome === undefined || scan.outcome === outcome),
        )
        .sort(byTimeThenId<ScanRecord>((scan) => scan.recordedAt));
      return copy(scans.at(-1) ?? null);
    },

    async insertDailyReport(report) {
      insertUnique(state.dailyReports, report.id, report, "daily_checks_pkey");
    },
    async saveModelBillDay(bill) {
      state.modelBillDays.set(`${bill.provider} ${bill.day}`, copy(bill));
    },
    async listModelBillDays(provider, since) {
      return [...state.modelBillDays.values()]
        .filter((bill) => bill.provider === provider && bill.day >= since)
        .sort((a, b) => a.day.localeCompare(b.day))
        .map((bill) => copy(bill));
    },
    async saveHostingBill(bill) {
      state.hostingBills.set(`${bill.provider} ${bill.month}`, copy(bill));
    },
    async saveServerUseDay(use) {
      state.serverUseDays.set(`${use.server} ${use.day}`, copy(use));
    },
    async listServerUseDays(since) {
      return [...state.serverUseDays.values()]
        .filter(({ day }) => day >= since)
        .sort((a, b) => a.day.localeCompare(b.day) || a.server.localeCompare(b.server))
        .map((use) => copy(use));
    },

    async saveProjectHealth(health) {
      state.projectHealth.set(health.projectId, copy(health));
    },

    async insertModelEvalJob(job) {
      if (job.end !== null) throw new Error("a model eval job starts with no end");
      if ([...state.modelEvalJobs.values()].some((j) => j.end === null)) {
        // The schema's model_eval_jobs_one_open: one open Job at a time.
        throw new StoreConflictError(
          "model_eval_jobs_one_open",
          "Duplicate key (model_eval_jobs_one_open)",
        );
      }
      insertUnique(state.modelEvalJobs, job.id, job, "model_eval_jobs_pkey");
    },
    async endModelEvalJob(id, end) {
      const job = state.modelEvalJobs.get(id);
      if (!job || job.end !== null) return false;
      state.modelEvalJobs.set(id, copy({ ...job, end }));
      return true;
    },
    async listModelEvalJobs({ sinceWeek, open }) {
      return copy(
        [...state.modelEvalJobs.values()]
          .filter((j) => j.weekStart >= sinceWeek || (open === true && j.end === null))
          .sort(byTimeThenId<ModelEvalJob>((j) => j.startedAt)),
      );
    },
    async insertModelEvalResult(result) {
      if (!state.modelEvalJobs.has(result.jobId)) {
        throw new Error("model_eval_results.job_id must name a job");
      }
      const key = `${result.jobId}/${result.seq}`;
      if (
        [...state.modelEvalResults.values()].some((r) => `${r.jobId}/${r.seq}` === key)
      ) {
        throw new StoreConflictError(
          "model_eval_results_job_id_seq_key",
          "Duplicate key (model_eval_results_job_id_seq_key)",
        );
      }
      insertUnique(
        state.modelEvalResults,
        result.id,
        result,
        "model_eval_results_pkey",
      );
    },
    async listModelEvalResults(jobIds) {
      const order = new Map(jobIds.map((id, i) => [id, i]));
      return copy(
        [...state.modelEvalResults.values()]
          .filter((r) => order.has(r.jobId))
          .sort(
            (a, b) =>
              (order.get(a.jobId) ?? 0) - (order.get(b.jobId) ?? 0) || a.seq - b.seq,
          ),
      );
    },

    async insertProjectSecretName(record) {
      if (!state.projects.has(record.projectId)) {
        throw new Error("project_secret_names.project_id must name a project");
      }
      // The form's name rule: the schema's check (migration 0030) refuses DB and ASSETS, and the
      // form also refuses BUCKET (ADR 0122).
      if (!isProductSecretName(record.name)) {
        throw new Error("project_secret_names.name must be a product secret's name");
      }
      insertUnique(
        state.projectSecretNames,
        record.id,
        record,
        "project_secret_names_pkey",
      );
    },
    async listProjectSecretNames(projectId) {
      return copy(
        [...state.projectSecretNames.values()]
          .filter((r) => r.projectId === projectId)
          .sort(byTimeThenId<ProjectSecretName>((r) => r.setAt)),
      );
    },

    async listClosures() {
      return copy([...state.closures]);
    },
  };
}

function cloneState(state: State): State {
  return {
    projects: new Map(state.projects),
    nodes: new Map(state.nodes),
    edges: new Map(state.edges),
    specVersions: new Map(state.specVersions),
    transitions: new Map(state.transitions),
    evidence: new Map(state.evidence),
    ingestKeys: new Map(state.ingestKeys),
    githubDeliveries: new Map(state.githubDeliveries),
    decisions: new Map(state.decisions),
    decisionEvents: new Map(state.decisionEvents),
    nodeDecisions: new Set(state.nodeDecisions),
    gateRequests: new Map(state.gateRequests),
    runs: new Map(state.runs),
    runTokens: new Map(state.runTokens),
    runHandles: new Map(state.runHandles),
    counters: new Map(state.counters),
    settings: new Map(state.settings),
    settingsLog: [...state.settingsLog],
    decisionPointRecords: new Map(state.decisionPointRecords),
    decisionPointOutcomes: new Map(state.decisionPointOutcomes),
    scans: new Map(state.scans),
    dailyReports: new Map(state.dailyReports),
    modelBillDays: new Map(state.modelBillDays),
    hostingBills: new Map(state.hostingBills),
    serverUseDays: new Map(state.serverUseDays),
    projectHealth: new Map(state.projectHealth),
    modelEvalJobs: new Map(state.modelEvalJobs),
    modelEvalResults: new Map(state.modelEvalResults),
    projectSecretNames: new Map(state.projectSecretNames),
    closures: state.closures,
  };
}

/**
 * A Store held in memory. Rows are never changed in place, so a shallow map copy is a snapshot.
 * `closures` is what Didi closed in the app, which the runner only reads: the caller changes it.
 */
export function createMemoryStore(closures: readonly Closure[] = []): Store {
  let state = emptyState(closures);
  let queue: Promise<unknown> = Promise.resolve();

  /** Runs one unit of work after every earlier one has finished. */
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work, work);
    queue = result.catch(() => undefined);
    return result;
  }

  // Each operation outside a transaction is its own serial unit, like an autocommit statement.
  const names = Object.keys(ops(state)) as (keyof StoreOps)[];
  const direct = Object.fromEntries(
    names.map((name) => [
      name,
      (...args: unknown[]) =>
        serial(() =>
          (ops(state)[name] as (...a: unknown[]) => Promise<unknown>)(...args),
        ),
    ]),
  ) as unknown as StoreOps;

  return {
    ...direct,
    transaction<T>(work: (tx: StoreOps) => Promise<T>): Promise<T> {
      return serial(async () => {
        const staged = cloneState(state);
        const result = await work(ops(staged));
        state = staged;
        return result;
      });
    },
  };
}

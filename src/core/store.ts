// The store interface the core depends on (build plan M1.2). The core defines it; an adapter
// implements it (src/adapters/store-postgres/). Shapes follow the factory schema (ADR 0104).
// Ids and times are always passed in: the core takes them from its injected id source and
// clock (D-162), so nothing here generates them.
import type { EvalRole } from "./model-eval.ts";
import type { DeployTargetName } from "./project-entry.ts";
import type { RunPrice } from "./routing.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface Project {
  id: string;
  slug: string;
  name: string;
  repo: string;
  linearProjectId: string | null;
  galleryPathOverride: string | null;
  privilegedPathsExtra: Json;
  prodRequiresApproval: boolean;
  stagingUrl: string | null;
  /**
   * Where the project's product runs (migration 0028, D-441, O-161): `cloudflare` for every
   * project the New project form records, and for every row recorded before the column.
   */
  deployTarget: DeployTargetName;
  /**
   * Whether the project asked for object storage (ADR 0122): its staging deploys bind the R2
   * bucket `<slug>-staging` as `BUCKET`. Migration 0044 records it; a row read back carries the
   * field only when true, and absent reads as false.
   */
  objectStorage?: boolean;
  createdAt: Date;
}

export type NodeType = "idea" | "work_item";
export type Track = "design" | "code" | "infra" | "docs";

export interface Node {
  id: string;
  projectId: string;
  type: NodeType;
  track: Track | null;
  state: string;
  substate: string | null;
  ownerRole: string;
  title: string;
  body: Json;
  hold: boolean;
  agentReady: boolean;
  stale: boolean;
  blockedReason: string | null;
  stateSince: Date;
  linearIssueId: string | null;
  linearStatusSynced: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/** The fields a state change writes. `version` is checked and incremented by the store. */
export interface NodeStateChange {
  state: string;
  substate: string | null;
  ownerRole: string;
  blockedReason: string | null;
  stateSince: Date;
  updatedAt: Date;
}

/**
 * `reworks` (migration 0015, D-233) links a rework item to the merged item whose change it undoes
 * or reworks after a Council `redo`: from the rework item to the original.
 */
export type EdgeType = "blocks" | "split_into" | "design_for" | "reworks";

export interface Edge {
  id: string;
  fromNode: string;
  toNode: string;
  type: EdgeType;
  createdAt: Date;
}

export interface Transition {
  id: string;
  nodeId: string;
  fromState: string;
  toState: string;
  fromSubstate: string | null;
  toSubstate: string | null;
  triggerKind: "event" | "reconcile" | "bot_report" | "human" | "timeout";
  triggerRef: string | null;
  actorKind: "runner" | "bot" | "operator" | "council";
  actorId: string;
  guardResult: Json;
  evidenceIds: string[];
  specVersion: string;
  mode: "applied" | "dry_run";
  reason: string | null;
  at: Date;
}

export type EvidenceKind =
  | "ci_run"
  | "test_report"
  | "preview_check"
  | "staging_check"
  | "staging_deploy"
  | "staging_deploy_failed"
  | "staging_no_result"
  | "qa_verdict"
  | "visual_comparison"
  | "merge_check"
  | "merge_commit"
  | "spec_paths"
  | "dispatch_record"
  | "docs_note"
  | "screenshot"
  | "agent_report"
  | "failure_count"
  /** A finding the Scanner folded into an open scanner idea (migration 0018, D-301, O-93). */
  | "scan_scope_update"
  /** A scan that no longer found any of a scanner idea's findings, once per commit (D-301). */
  | "scan_not_found";

export interface Evidence {
  id: string;
  nodeId: string;
  runId: string | null;
  kind: EvidenceKind;
  ref: string;
  commitSha: string | null;
  payload: Json;
  recordedBy: string;
  recordedAt: Date;
  supersedesId: string | null;
}

export type DecisionKind =
  "approval" | "answer" | "council_decision" | "interview_answer" | "product_direction";

export interface Decision {
  id: string;
  projectId: string;
  nodeId: string | null;
  kind: DecisionKind;
  scope: Json;
  textVerbatim: string;
  byActor: string;
  recordedAt: Date;
}

export interface DecisionEvent {
  id: string;
  decisionId: string;
  kind: "reversed" | "superseded";
  byDecisionId: string | null;
  reason: string | null;
  recordedBy: string;
  recordedAt: Date;
}

/** A decision with its status derived from its event (the `decisions_current` view). */
export interface CurrentDecision extends Decision {
  status: "active" | "reversed" | "superseded";
  replacedById: string | null;
  statusChangedAt: Date | null;
}

export type GateKind =
  | "visual_approval"
  | "new_credentials"
  | "drop_data"
  | "dns"
  | "pii_access"
  | "spend"
  | "send_message"
  | "production_deploy"
  | "scope"
  | "escalation"
  | "playbook_rule"
  | "privileged_path"
  | "council_question";

export type GateStatus = "open" | "answered" | "superseded" | "expired" | "cancelled";

export interface GateRequest {
  id: string;
  projectId: string;
  nodeId: string | null;
  topicKey: string;
  kind: GateKind;
  owner: "didi" | "council";
  blocking: boolean;
  payload: Json;
  approvalUrl: string | null;
  status: GateStatus;
  decisionId: string | null;
  supersededBy: string | null;
  createdAt: Date;
  answeredAt: Date | null;
  lastNotifiedAt: Date | null;
}

/** How a gate request leaves `open`. The store checks it was still open. */
export type GateClose =
  | { status: "answered"; decisionId: string; at: Date }
  | { status: "superseded"; supersededBy: string; at: Date }
  | { status: "expired" | "cancelled"; at: Date };

export type RunOutcome =
  "success" | "fail" | "timeout" | "cancelled" | "budget_exceeded" | "usage_exhausted";

/** Why a run ended `usage_exhausted` (ADR 0106 section 6). Only money fixes `out_of_credit`. */
export type UsageExhaustedCause = "rate_limit" | "capacity" | "out_of_credit";

export interface Run {
  id: string;
  projectId: string;
  nodeId: string | null;
  bot: string;
  agentId: string | null;
  runtime: string;
  model: string;
  headSha: string | null;
  /** The pull request a QA run reviews (ADR 0112). */
  prNumber: number | null;
  botVersion: string;
  startedAt: Date;
  endedAt: Date | null;
  outcome: RunOutcome | null;
  turns: number | null;
  minutes: number | null;
  costUsd: number | null;
  tokens: Json;
  budget: Json;
  parentRunId: string | null;
  transcriptRef: string | null;
  usageExhaustedCause: UsageExhaustedCause | null;
  retryAfterSeconds: number | null;
  // The route the core chose at admission (ADR 0114 section 2, migration 0005). `model` above is
  // the route's model.
  /** From contracts/task-types.yaml, for example `developer:code`. */
  taskType: string;
  /** The provider entry name, as in the egress proxy's provider list. */
  provider: string;
  /** From the model catalog. Kept on the run so the QA independence rule reads the store. */
  modelFamily: string;
  serviceTierRequested: ServiceTier;
  /** The tier the provider's responses reported; null when none reported it. */
  serviceTierServed: ServedTier | null;
  routingPolicyVersion: string;
  modelCatalogVersion: string;
  /** Flex capacity rejections retried inside the run (ADR 0114 section 9). */
  capacityRetries: number | null;
  capacityWaitSeconds: number | null;
  /** Time to the first output token of the first request, where the runtime reports it. */
  firstTokenMs: number | null;
  /** The runtime's own cost figure, kept for comparison with `costUsd`. */
  reportedCostUsd: number | null;
  /**
   * The route's prices from the catalog version on the run, copied at admission (migration 0008).
   * `costUsd` is worked out from it. Null only for a run recorded without one: it is not priced.
   */
  modelPrice: RunPrice | null;
  /**
   * The topic key of the question a Council run answers (`escalation:<node id>` or
   * `decision-reversed:<decision id>`, migration 0014, D-228). Null for every other run.
   */
  questionTopic: string | null;
}

/** A provider service tier (ADR 0114 section 8). */
export type ServiceTier = "standard" | "flex" | "priority";

/** The tier a run was served at: one tier, or `mixed` when its responses differed. */
export type ServedTier = ServiceTier | "mixed";

export interface RunEnd {
  endedAt: Date;
  outcome: RunOutcome;
  turns: number | null;
  minutes: number | null;
  costUsd: number | null;
  tokens: Json;
  transcriptRef: string | null;
  /** Set only, and always, when the outcome is `usage_exhausted`. */
  usageExhaustedCause: UsageExhaustedCause | null;
  /** The provider's retry-after, only with `usage_exhausted`. */
  retryAfterSeconds: number | null;
  // What the runtime measured about the route (ADR 0114 sections 2, 8 and 9); null when unknown.
  serviceTierServed: ServedTier | null;
  capacityRetries: number | null;
  capacityWaitSeconds: number | null;
  firstTokenMs: number | null;
  reportedCostUsd: number | null;
}

export type CounterKind = "failure" | "qa_round";

export interface Setting {
  key: string;
  value: Json;
  updatedBy: string;
  updatedAt: Date;
}

/** One logged change of a setting (`settings_log`, append-only, written by its trigger). */
export interface SettingChange {
  key: string;
  /** Null when the change created the setting. */
  oldValue: Json | null;
  newValue: Json;
  changedBy: string;
  changedAt: Date;
}

export interface SpecVersion {
  version: string;
  contentHash: string;
  loadedAt: Date;
}

export interface DecisionPointRecord {
  id: string;
  projectId: string;
  nodeId: string | null;
  decisionPoint: string;
  deciderId: string;
  inputHash: string;
  output: Json;
  confidence: number;
  recordedAt: Date;
}

export type AgentRole = "developer" | "qa" | "designer" | "council" | "triage";

/** A per-run agent credential (ADR 0102). Only the token's SHA-256 hash is ever stored. */
export interface RunToken {
  tokenHash: string;
  runId: string;
  role: AgentRole;
  projectId: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface DecisionPointOutcome {
  id: string;
  recordId: string;
  outcome: Json;
  recordedBy: string;
  recordedAt: Date;
}

export type GithubDeliveryOutcome = "recorded" | "ignored" | "rejected";

/** One GitHub webhook delivery the receiver handled (ADR 0113 section 3). Never the payload. */
export interface GithubDelivery {
  /** `X-GitHub-Delivery`. */
  deliveryId: string;
  eventType: string;
  /** `owner/name`, or null when a signed payload named none. */
  repository: string | null;
  receivedAt: Date;
  outcome: GithubDeliveryOutcome;
  /** A short fixed reason from the ingestion code, never text from the payload. */
  reason: string | null;
}

/** A node's latest `dispatch_record`: the repository and branch its PR must come from. */
export interface Dispatch {
  nodeId: string;
  repo: string;
  branch: string;
}

/**
 * One run of the Scanner's stage 1 over a project's repository (migration 0017, D-300, O-92),
 * written by the runner only. `summary` is what the daily check shows: for `scanned`, the
 * findings by check and which became ideas, were merged or were over the cap; for `failed`, the
 * fixed name of the step that failed. Append-only.
 */
export interface ScanRecord {
  id: string;
  projectId: string;
  /** The commit scanned; null when the scan failed before it knew one. */
  commitSha: string | null;
  outcome: "scanned" | "failed";
  summary: Json;
  recordedBy: string;
  recordedAt: Date;
}

/** What one model used, as its provider billed it. */
export interface BilledModel {
  model: string;
  usd: number;
  requests: number;
  /** Everything read, `cachedTokens` included. */
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
}

/** One day of a provider's bill (`factory.model_bill_days`, migration 0061). */
export interface ModelBillDay {
  provider: string;
  /** The Toronto day, as YYYY-MM-DD. */
  day: string;
  /** Empty for a day without use. */
  models: BilledModel[];
  readAt: Date;
}

/** One month of a hosting provider's bill (`factory.hosting_bills`, migration 0062). */
export interface HostingBill {
  provider: string;
  /** As YYYY-MM. */
  month: string;
  /** Tax included. */
  usd: number;
  taxUsd: number;
  /** What the amount covers: up to this moment, or the month's end. */
  billedThrough: Date;
  readAt: Date;
}

/** How busy a server was in one step of a day (../core/hosting.ts, `STEP_MS`). */
export interface ServerUseStep {
  /** The start of the step, in ISO 8601. */
  at: string;
  /** The most memory in use. */
  memoryGb: number;
  /** The share of the processor's time with nothing to do, from 0 to 1. */
  idle: number;
}

/** One server's Toronto day (`factory.server_use_days`, migrations 0062 and 0063). */
export interface ServerUseDay {
  server: string;
  day: string;
  steps: ServerUseStep[];
  /** The provider's ids of the servers it was read from: two on a day the server was replaced. */
  hosts: string[];
  readAt: Date;
}

/** An open pull request in a project's repository that no plan of Foreman's shows. */
export interface HealthPullRequest {
  number: number;
  title: string;
  /** A version update that Dependabot opened. */
  isUpdate: boolean;
  /** In ISO 8601. */
  openedAt: string;
  /** Null while its checks run, or with none. */
  passes: boolean | null;
}

/** What needs a look in a project's repository (`factory.project_health`, migration 0067). */
export interface ProjectHealth {
  projectId: string;
  /** Whether main passes its checks. Null while they run, or with none. */
  mainPasses: boolean | null;
  pullRequests: HealthPullRequest[];
  /** Serious known holes in what the project ships. Null when GitHub does not look for them. */
  securityHoles: number | null;
  /** Serious findings of the code scan. Null when there is no scan. */
  codeFindings: number | null;
  readAt: Date;
}

/** One saved daily check (`factory.daily_checks`, migration 0047). Append-only. */
export interface DailyReportRecord {
  id: string;
  madeAt: Date;
  /** Ideas and items that took a step towards done in the check's 24 hours. */
  movedForward: number;
  /** Open requests that Didi owns. */
  waitingForDidi: number;
  /** How many of those hold work up. Null in the rows from before migration 0057. */
  blockingForDidi: number | null;
  /** How long the oldest of them has waited, 0 when none waits. Null as above. */
  longestWaitMinutes: number | null;
  /** The recorded cost of the runs that ended in the check's 24 hours. */
  spentUsd: number;
  /** The projects whose last scan ran in the check's 24 hours, and how many of those failed. */
  scans: number;
  scansFailed: number;
  scanFindings: number;
  scanNewIdeas: number;
}

/**
 * One weekly model test Job (migration 0027, D-430, D-432, D-433, O-156), written by the runner
 * only: recorded when the weekly flow starts it, ended once when a later run of the flow reads its
 * result or finds it failed. `plan` is the plan the Job was given: each entry's model, provider,
 * tier, catalog price and roles, and whether it is Claude's baseline. No secret, no model text.
 */
export interface ModelEvalJob {
  /** The Job's id, also its run id (`FOREMAN_RUN_ID`). */
  id: string;
  /** The Sunday (UTC) its week starts on, `YYYY-MM-DD` (src/core/model-eval.ts). */
  weekStart: string;
  startedAt: Date;
  /** Past this, the Job has passed its deadline: the flow stops waiting for it. */
  deadlineAt: Date;
  /** Whether the plan holds Claude's monthly baseline (D-429). */
  baseline: boolean;
  capUsd: number;
  /** What earlier Jobs of the week spent, as the Job was told. */
  spentBeforeUsd: number;
  plan: Json;
  recordedBy: string;
  end: ModelEvalJobEnd | null;
}

/** How a weekly model test Job ended. */
export interface ModelEvalJobEnd {
  endedAt: Date;
  /** `finished`: its result was read, checked and stored. `failed`: it was not. */
  outcome: "finished" | "failed";
  /** For `failed`: a fixed code (src/core/model-eval.ts `JOB_FAILURES`). Null when finished. */
  reason: string | null;
  /** For `failed`: the Job's own error text, plain words only and cut short, or null. */
  detail: string | null;
  /** What the Job spent: its result's total when finished, 0 when it never started, else null. */
  spentUsd: number | null;
}

/**
 * One run of a weekly model test Job's result (migration 0027, D-430): a case on a model, as the
 * Job reported and the runner checked it. Append-only. Only fixed codes, counts, amounts and the
 * facts the runner's own checks read (QA's verdict and finding files, Triage's item count, the
 * Council's outcome and flags): never a model's text.
 */
/** The two sets of the weekly cases (D-554): the tuning target, and the holdout for decisions. */
export type EvalCaseSet = "open" | "holdout";

export interface ModelEvalResult {
  id: string;
  jobId: string;
  /** Its place in the Job's order, from 1. */
  seq: number;
  caseId: string;
  caseVersion: number;
  /** The set its case was in when it ran (D-554). `open` for rows before migration 0043. */
  caseSet: EvalCaseSet;
  role: EvalRole;
  model: string;
  provider: string;
  tier: ServiceTier;
  baseline: boolean;
  outcome: "correct" | "wrong" | "unusable" | "error" | "skipped";
  reason: string;
  turns: number;
  tokens: Json;
  costUsd: number;
  serviceTierServed: ServedTier | null;
  minutes: number;
  providerError: Json | null;
  facts: Json | null;
  /** Only for `discussion_rejected`: why, as a fixed code (D-494). Null before migration 0034. */
  rejection: string | null;
  recordedBy: string;
  recordedAt: Date;
}

/**
 * A product secret's name, set on a project's staging Worker by the Set project secret form
 * (migration 0030, D-440, O-163). Append-only: one row each time a secret is set. Never a value.
 */
export interface ProjectSecretName {
  id: string;
  projectId: string;
  /** The form's rule (`isProductSecretName`, ./deploy-target.ts). */
  name: string;
  setAt: Date;
  /** The form's Windmill run, when its id is a UUID; null otherwise. */
  windmillRunId: string | null;
  recordedBy: string;
}

/** What Didi can mark in the app (ADR 0134): a plan as closed, or a project as archived. */
export type ClosureMark = "wont_do" | "already_done" | "archived";

/** One mark that stands (migration 0059). It names a plan or a project, never both. */
export interface Closure {
  /** The plan's idea, its item with no idea, or its thread that has no idea yet. */
  workId: string | null;
  projectId: string | null;
  mark: ClosureMark;
  /** Didi's words, or empty. */
  reason: string;
  at: Date;
}

/** A write the store refused because of a uniqueness rule, for example a second open gate request. */
export class StoreConflictError extends Error {
  readonly constraint: string;
  constructor(constraint: string, message: string) {
    super(message);
    this.name = "StoreConflictError";
    this.constraint = constraint;
  }
}

/** Every read and write the core needs. Implementations hold no business rules. */
export interface StoreOps {
  insertProject(project: Project): Promise<void>;
  getProject(id: string): Promise<Project | null>;
  /** The project with this slug (unique, schema), or null. */
  getProjectBySlug(slug: string): Promise<Project | null>;
  /** Every project, by slug. */
  listProjects(): Promise<Project[]>;
  /**
   * Locks the project row until the transaction ends, so two writers that read the project's
   * nodes and then insert (the Scanner's dedupe, O-92) take turns. Use inside `transaction`.
   */
  lockProject(id: string): Promise<boolean>;

  insertNode(node: Node): Promise<void>;
  getNode(id: string): Promise<Node | null>;
  /** Locks the node row until the transaction ends. Use inside `transaction`. */
  getNodeForUpdate(id: string): Promise<Node | null>;
  listNodes(filter: { projectId?: string; state?: string }): Promise<Node[]>;
  /**
   * Writes a state change only if the node is still at `expectedVersion`, and increments the
   * version. Returns false when another writer got there first (schema invariant 1).
   */
  changeNodeState(
    id: string,
    expectedVersion: number,
    change: NodeStateChange,
  ): Promise<boolean>;
  setNodeFlags(
    id: string,
    flags: Partial<Pick<Node, "hold" | "agentReady" | "stale">>,
    updatedAt: Date,
  ): Promise<void>;

  insertEdge(edge: Edge): Promise<void>;
  listEdges(filter: {
    fromNode?: string;
    toNode?: string;
    type?: EdgeType;
  }): Promise<Edge[]>;

  insertSpecVersion(spec: SpecVersion): Promise<void>;
  getSpecVersion(version: string): Promise<SpecVersion | null>;

  insertTransition(transition: Transition): Promise<void>;
  listTransitions(nodeId: string): Promise<Transition[]>;

  insertEvidence(evidence: Evidence): Promise<void>;
  /**
   * Inserts evidence under an ingest key unless evidence with that key exists (ADR 0113).
   * Returns true when it inserted, false when the fact was already recorded.
   */
  insertEvidenceOnce(evidence: Evidence, ingestKey: string): Promise<boolean>;
  listEvidence(filter: {
    nodeId: string;
    commitSha?: string;
    kind?: EvidenceKind;
  }): Promise<Evidence[]>;

  /**
   * Each node's latest `dispatch_record` that names `repo` (and `branch`, when given). A node
   * whose latest dispatch names another repository or branch is not returned.
   */
  listDispatches(filter: { repo: string; branch?: string }): Promise<Dispatch[]>;

  /** Records a webhook delivery. Returns false, writing nothing, if its id was already recorded. */
  recordGithubDelivery(delivery: GithubDelivery): Promise<boolean>;
  getGithubDelivery(deliveryId: string): Promise<GithubDelivery | null>;

  insertDecision(decision: Decision): Promise<void>;
  insertDecisionEvent(event: DecisionEvent): Promise<void>;
  getDecision(id: string): Promise<CurrentDecision | null>;
  linkNodeToDecision(nodeId: string, decisionId: string): Promise<void>;
  listNodesForDecision(decisionId: string): Promise<string[]>;
  /** Decisions about a node: recorded on it, or linked to it through `node_decisions`. Oldest first. */
  listDecisionsForNode(nodeId: string): Promise<CurrentDecision[]>;
  /**
   * Decisions recorded on a node (`decisions.node_id`), without the `node_decisions` links, which
   * the state API's database role cannot read. Oldest first.
   */
  listDecisionsRecordedOn(nodeId: string): Promise<CurrentDecision[]>;
  /**
   * The project's newest decisions, newest first (`recordedAt`, then id), at most `limit` (a
   * whole number, 0 or more), with how many match in all (ADR 0119 slice 3a). `status` keeps only
   * the decisions with that status; `notRecordedOn` leaves out the decisions recorded on that
   * node, and keeps those recorded on no node.
   */
  listProjectDecisions(filter: {
    projectId: string;
    limit: number;
    status?: CurrentDecision["status"];
    notRecordedOn?: string;
  }): Promise<{ decisions: CurrentDecision[]; total: number }>;

  insertGateRequest(request: GateRequest): Promise<void>;
  getGateRequest(id: string): Promise<GateRequest | null>;
  findOpenGateRequest(projectId: string, topicKey: string): Promise<GateRequest | null>;
  listOpenGateRequests(projectId: string): Promise<GateRequest[]>;
  /** Every request on the topic, open or closed, oldest first. */
  listGateRequests(projectId: string, topicKey: string): Promise<GateRequest[]>;
  /**
   * Every request on the topic in any project, open or closed, oldest first (ADR 0119 slice 4c: a
   * documentation site is asked about once across projects). With `{prefix: true}`, every
   * request whose topic starts with `topicKey`.
   */
  listGateRequestsByTopic(
    topicKey: string,
    match?: { prefix: true },
  ): Promise<GateRequest[]>;
  /**
   * Every request on the node, open or closed, of any topic, oldest first (D-305, D-308: the
   * cancel's move closes the item's open requests).
   */
  listGateRequestsForNode(nodeId: string): Promise<GateRequest[]>;
  /** Moves an open request to a closed status. Returns false if it was no longer open. */
  closeGateRequest(id: string, close: GateClose): Promise<boolean>;
  /**
   * Records that Didi was alerted to an open request (ADR 0124): sets `last_notified_at` once.
   * Returns false if the request is not open or was already marked.
   */
  markGateRequestNotified(id: string, at: Date): Promise<boolean>;

  insertRun(run: Run): Promise<void>;
  insertRunToken(token: RunToken): Promise<void>;
  getRunToken(tokenHash: string): Promise<RunToken | null>;
  /** Revokes the run's token, if it has one that is not revoked yet. Returns true if it did. */
  revokeRunToken(runId: string, at: Date): Promise<boolean>;
  getRun(id: string): Promise<Run | null>;
  /** A node's runs, oldest first. */
  listRuns(filter: { nodeId: string }): Promise<Run[]>;
  /** Every run with no end yet, across all projects, oldest first. */
  listActiveRuns(): Promise<Run[]>;
  /**
   * Makes run admission one at a time: a second caller waits here until the first one's
   * transaction ends. Use inside `transaction`, before reading the active runs.
   */
  lockRunAdmission(): Promise<void>;
  /** Records how a run ended. Returns false if it had already ended. */
  endRun(id: string, end: RunEnd): Promise<boolean>;
  /**
   * Keeps the runtime's handle on a run (migration 0006), so a later flow can poll or cancel it.
   * Writes only while the run has not ended and has no handle yet; returns false otherwise.
   */
  setRunHandle(id: string, handle: Json): Promise<boolean>;
  /** The handle the runtime returned for the run, or null when none was kept. */
  getRunHandle(id: string): Promise<Json | null>;

  getCounter(nodeId: string, kind: CounterKind): Promise<number>;
  setCounter(nodeId: string, kind: CounterKind, count: number, at: Date): Promise<void>;

  getSetting(key: string): Promise<Setting | null>;
  setSetting(setting: Setting): Promise<void>;
  /**
   * Locks the setting's row until the transaction ends, so two writers that read a setting and
   * write it back take turns (the trusted documentation list, ADR 0119 slice 4c). Returns false
   * when the setting does not exist, which locks nothing. Use inside `transaction`.
   */
  lockSetting(key: string): Promise<boolean>;
  /** The setting's logged changes, oldest first (`settings_log`). */
  listSettingChanges(key: string): Promise<SettingChange[]>;

  insertDecisionPointRecord(record: DecisionPointRecord): Promise<void>;
  insertDecisionPointOutcome(outcome: DecisionPointOutcome): Promise<void>;

  /** Records one scan (migration 0017). */
  insertScan(scan: ScanRecord): Promise<void>;
  /**
   * The project's most recent scan, by `recordedAt` then id, or null; with `outcome`, the most
   * recent scan with that outcome (the guard `scanner_finding_gone` reads the latest that ran).
   */
  getLatestScan(
    projectId: string,
    outcome?: ScanRecord["outcome"],
  ): Promise<ScanRecord | null>;

  /** Records the numbers of one daily check (migration 0047). */
  insertDailyReport(report: DailyReportRecord): Promise<void>;

  /** Stores one day of a provider's bill, in place of an earlier reading (migration 0061). */
  saveModelBillDay(bill: ModelBillDay): Promise<void>;
  /** A provider's stored days from `since` on, oldest first. */
  listModelBillDays(provider: string, since: string): Promise<ModelBillDay[]>;

  /** Stores one month of a hosting bill, in place of an earlier reading (migration 0062). */
  saveHostingBill(bill: HostingBill): Promise<void>;
  /** Stores one server's day, in place of an earlier reading (migration 0062). */
  saveServerUseDay(use: ServerUseDay): Promise<void>;
  /** Every server's stored days from `since` on, oldest first. */
  listServerUseDays(since: string): Promise<ServerUseDay[]>;

  /** Stores a project's health, in place of the earlier reading (migration 0067). */
  saveProjectHealth(health: ProjectHealth): Promise<void>;

  /** Records a weekly model test Job as started, with no end (migration 0027). */
  insertModelEvalJob(job: ModelEvalJob): Promise<void>;
  /** Records how the Job ended. Returns false, writing nothing, if it had already ended. */
  endModelEvalJob(id: string, end: ModelEvalJobEnd): Promise<boolean>;
  /**
   * The weekly model test Jobs, oldest first: those whose week starts on or after `sinceWeek`
   * (`YYYY-MM-DD`), and with `open`, also every one with no end, whatever its week.
   */
  listModelEvalJobs(filter: {
    sinceWeek: string;
    open?: true;
  }): Promise<ModelEvalJob[]>;
  /** Records one run of a Job's result (migration 0027). */
  insertModelEvalResult(result: ModelEvalResult): Promise<void>;
  /** The results of the given Jobs, by Job and then by their place in the Job's order. */
  listModelEvalResults(jobIds: readonly string[]): Promise<ModelEvalResult[]>;

  /** Records a product secret's name as set on the project's staging Worker (migration 0030). */
  insertProjectSecretName(record: ProjectSecretName): Promise<void>;
  /** The product secret names recorded for a project, oldest first. */
  listProjectSecretNames(projectId: string): Promise<ProjectSecretName[]>;

  /** The plans Didi closed and the projects Didi archived that were not reopened since. */
  listClosures(): Promise<Closure[]>;
}

export interface Store extends StoreOps {
  /** Runs `work` in one database transaction: all of it commits, or none of it does. */
  transaction<T>(work: (tx: StoreOps) => Promise<T>): Promise<T>;
}

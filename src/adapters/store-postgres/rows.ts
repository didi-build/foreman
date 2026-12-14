// Maps factory schema rows (snake_case, from the pg driver) to the core's types and back.
// The driver returns `numeric` as a string, so those columns are converted here.
import type {
  CurrentDecision,
  Decision,
  Edge,
  Evidence,
  GateRequest,
  GithubDelivery,
  Json,
  ModelEvalJob,
  ModelEvalResult,
  Node,
  Project,
  ProjectSecretName,
  Run,
  RunToken,
  ScanRecord,
  Setting,
  SettingChange,
  SpecVersion,
  Transition,
} from "../../core/store.ts";
import { storableJson } from "../../core/storable-text.ts";

type Row = Record<string, unknown>;

const num = (value: unknown): number | null => (value === null ? null : Number(value));

/**
 * jsonb parameters are sent as text, so arrays are not mistaken for Postgres arrays. Every string
 * in the value, keys included, is made storable first (O-182): jsonb refuses NUL and a lone
 * surrogate half, which `JSON.stringify` would send as escapes.
 */
export const json = (value: Json): string => JSON.stringify(storableJson(value));

export const toProject = (r: Row): Project => ({
  id: r.id as string,
  slug: r.slug as string,
  name: r.name as string,
  repo: r.repo as string,
  linearProjectId: r.linear_project_id as string | null,
  galleryPathOverride: r.gallery_path_override as string | null,
  privilegedPathsExtra: r.privileged_paths_extra as Json,
  prodRequiresApproval: r.prod_requires_approval as boolean,
  stagingUrl: r.staging_url as string | null,
  deployTarget: r.deploy_target as Project["deployTarget"],
  // Only a project with a bucket carries the field; absent reads as false (ADR 0122).
  ...(r.object_storage === true ? { objectStorage: true } : {}),
  createdAt: r.created_at as Date,
});

export const toNode = (r: Row): Node => ({
  id: r.id as string,
  projectId: r.project_id as string,
  type: r.type as Node["type"],
  track: r.track as Node["track"],
  state: r.state as string,
  substate: r.substate as string | null,
  ownerRole: r.owner_role as string,
  title: r.title as string,
  body: r.body as Json,
  hold: r.hold as boolean,
  agentReady: r.agent_ready as boolean,
  stale: r.stale as boolean,
  blockedReason: r.blocked_reason as string | null,
  stateSince: r.state_since as Date,
  linearIssueId: r.linear_issue_id as string | null,
  linearStatusSynced: r.linear_status_synced as string | null,
  version: r.version as number,
  createdAt: r.created_at as Date,
  updatedAt: r.updated_at as Date,
});

export const toEdge = (r: Row): Edge => ({
  id: r.id as string,
  fromNode: r.from_node as string,
  toNode: r.to_node as string,
  type: r.type as Edge["type"],
  createdAt: r.created_at as Date,
});

export const toSpecVersion = (r: Row): SpecVersion => ({
  version: r.version as string,
  contentHash: r.content_hash as string,
  loadedAt: r.loaded_at as Date,
});

export const toTransition = (r: Row): Transition => ({
  id: r.id as string,
  nodeId: r.node_id as string,
  fromState: r.from_state as string,
  toState: r.to_state as string,
  fromSubstate: r.from_substate as string | null,
  toSubstate: r.to_substate as string | null,
  triggerKind: r.trigger_kind as Transition["triggerKind"],
  triggerRef: r.trigger_ref as string | null,
  actorKind: r.actor_kind as Transition["actorKind"],
  actorId: r.actor_id as string,
  guardResult: r.guard_result as Json,
  evidenceIds: r.evidence_ids as string[],
  specVersion: r.spec_version as string,
  mode: r.mode as Transition["mode"],
  reason: r.reason as string | null,
  at: r.at as Date,
});

export const toEvidence = (r: Row): Evidence => ({
  id: r.id as string,
  nodeId: r.node_id as string,
  runId: r.run_id as string | null,
  kind: r.kind as Evidence["kind"],
  ref: r.ref as string,
  commitSha: r.commit_sha as string | null,
  payload: r.payload as Json,
  recordedBy: r.recorded_by as string,
  recordedAt: r.recorded_at as Date,
  supersedesId: r.supersedes_id as string | null,
});

export const toGithubDelivery = (r: Row): GithubDelivery => ({
  deliveryId: r.delivery_id as string,
  eventType: r.event_type as string,
  repository: r.repository as string | null,
  receivedAt: r.received_at as Date,
  outcome: r.outcome as GithubDelivery["outcome"],
  reason: r.reason as string | null,
});

const toDecision = (r: Row): Decision => ({
  id: r.id as string,
  projectId: r.project_id as string,
  nodeId: r.node_id as string | null,
  kind: r.kind as Decision["kind"],
  scope: r.scope as Json,
  textVerbatim: r.text_verbatim as string,
  byActor: r.by_actor as string,
  recordedAt: r.recorded_at as Date,
});

export const toCurrentDecision = (r: Row): CurrentDecision => ({
  ...toDecision(r),
  status: r.status as CurrentDecision["status"],
  replacedById: r.replaced_by_id as string | null,
  statusChangedAt: r.status_changed_at as Date | null,
});

export const toGateRequest = (r: Row): GateRequest => ({
  id: r.id as string,
  projectId: r.project_id as string,
  nodeId: r.node_id as string | null,
  topicKey: r.topic_key as string,
  kind: r.kind as GateRequest["kind"],
  owner: r.owner as GateRequest["owner"],
  blocking: r.blocking as boolean,
  payload: r.payload as Json,
  approvalUrl: r.approval_url as string | null,
  status: r.status as GateRequest["status"],
  decisionId: r.decision_id as string | null,
  supersededBy: r.superseded_by as string | null,
  createdAt: r.created_at as Date,
  answeredAt: r.answered_at as Date | null,
  lastNotifiedAt: r.last_notified_at as Date | null,
});

export const toRun = (r: Row): Run => ({
  id: r.id as string,
  projectId: r.project_id as string,
  nodeId: r.node_id as string | null,
  bot: r.bot as string,
  agentId: r.agent_id as string | null,
  runtime: r.runtime as string,
  model: r.model as string,
  headSha: r.head_sha as string | null,
  prNumber: r.pr_number as number | null,
  botVersion: r.bot_version as string,
  startedAt: r.started_at as Date,
  endedAt: r.ended_at as Date | null,
  outcome: r.outcome as Run["outcome"],
  turns: r.turns as number | null,
  minutes: num(r.minutes),
  costUsd: num(r.cost_usd),
  tokens: r.tokens as Json,
  budget: r.budget as Json,
  parentRunId: r.parent_run_id as string | null,
  transcriptRef: r.transcript_ref as string | null,
  usageExhaustedCause: r.usage_exhausted_cause as Run["usageExhaustedCause"],
  retryAfterSeconds: r.retry_after_seconds as number | null,
  taskType: r.task_type as string,
  provider: r.provider as string,
  modelFamily: r.model_family as string,
  serviceTierRequested: r.service_tier_requested as Run["serviceTierRequested"],
  serviceTierServed: r.service_tier_served as Run["serviceTierServed"],
  routingPolicyVersion: r.routing_policy_version as string,
  modelCatalogVersion: r.model_catalog_version as string,
  capacityRetries: r.capacity_retries as number | null,
  capacityWaitSeconds: r.capacity_wait_seconds as number | null,
  firstTokenMs: r.first_token_ms as number | null,
  reportedCostUsd: num(r.reported_cost_usd),
  modelPrice: r.model_price as Run["modelPrice"],
  questionTopic: r.question_topic as string | null,
});

export const toRunToken = (r: Row): RunToken => ({
  tokenHash: r.token_hash as string,
  runId: r.run_id as string,
  role: r.role as RunToken["role"],
  projectId: r.project_id as string,
  expiresAt: r.expires_at as Date,
  revokedAt: r.revoked_at as Date | null,
});

export const toSetting = (r: Row): Setting => ({
  key: r.key as string,
  value: r.value as Json,
  updatedBy: r.updated_by as string,
  updatedAt: r.updated_at as Date,
});

export const toSettingChange = (r: Row): SettingChange => ({
  key: r.key as string,
  oldValue: (r.old_value ?? null) as Json | null,
  newValue: r.new_value as Json,
  changedBy: r.changed_by as string,
  changedAt: r.changed_at as Date,
});

export const toScanRecord = (r: Row): ScanRecord => ({
  id: r.id as string,
  projectId: r.project_id as string,
  commitSha: r.commit_sha as string | null,
  outcome: r.outcome as ScanRecord["outcome"],
  summary: r.summary as Json,
  recordedBy: r.recorded_by as string,
  recordedAt: r.recorded_at as Date,
});

/** A weekly model test Job (migration 0027). `week_start` is read as text, never as a Date. */
export const toModelEvalJob = (r: Row): ModelEvalJob => ({
  id: r.id as string,
  weekStart: r.week_start_text as string,
  startedAt: r.started_at as Date,
  deadlineAt: r.deadline_at as Date,
  baseline: r.baseline as boolean,
  capUsd: Number(r.cap_usd),
  spentBeforeUsd: Number(r.spent_before_usd),
  plan: r.plan as Json,
  recordedBy: r.recorded_by as string,
  end:
    r.ended_at === null
      ? null
      : {
          endedAt: r.ended_at as Date,
          outcome: r.outcome as "finished" | "failed",
          reason: r.reason as string | null,
          detail: r.detail as string | null,
          spentUsd: num(r.spent_usd),
        },
});

export const toModelEvalResult = (r: Row): ModelEvalResult => ({
  id: r.id as string,
  jobId: r.job_id as string,
  seq: r.seq as number,
  caseId: r.case_id as string,
  caseVersion: r.case_version as number,
  caseSet: r.case_set as ModelEvalResult["caseSet"],
  role: r.role as ModelEvalResult["role"],
  model: r.model as string,
  provider: r.provider as string,
  tier: r.tier as ModelEvalResult["tier"],
  baseline: r.baseline as boolean,
  outcome: r.outcome as ModelEvalResult["outcome"],
  reason: r.reason as string,
  turns: r.turns as number,
  tokens: r.tokens as Json,
  costUsd: Number(r.cost_usd),
  serviceTierServed: r.service_tier_served as ModelEvalResult["serviceTierServed"],
  minutes: Number(r.minutes),
  providerError: r.provider_error as Json | null,
  facts: r.facts as Json | null,
  rejection: r.rejection as string | null,
  recordedBy: r.recorded_by as string,
  recordedAt: r.recorded_at as Date,
});

export const toProjectSecretName = (r: Row): ProjectSecretName => ({
  id: r.id as string,
  projectId: r.project_id as string,
  name: r.name as string,
  setAt: r.set_at as Date,
  windmillRunId: r.windmill_run_id as string | null,
  recordedBy: r.recorded_by as string,
});

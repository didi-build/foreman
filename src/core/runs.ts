// Agent runs: dispatch admission, budgets and run ends (ADR 0106 sections 6 and 7, ADR 0107,
// build plan M3.2). Plain rules over the store, with the clock and ids injected (D-162). The core
// decides; it never starts, stops or cancels a run itself. The runner does that through the agent
// runtime adapter and reports back here.
//
// Admission also chooses the run's model route (ADR 0114 sections 2 and 5): the route is recorded
// on the run, with its P-11 decision record, in the same transaction that inserts the run. The
// run's state API token is stored there too, as its hash (ADR 0102), and ending the run revokes it.
//
// A run's limits are its role's (the bot file's `limits`), except a task type with limits of its
// own (the bot file's `task_limits`): the close-only run of a cancelled item's pull request,
// `developer:close` and `designer:close` (D-318, ./pr-close.ts), which must have its own. A close
// run names its pull request, and admission refuses a second close run for the same pull request
// on the item, whatever the first one's end (`close_already_run`), under the admission lock.
//
// After a capacity end, a task type whose policy says `onCapacity: "next_candidate"` is not held
// by the usage-exhausted wait when a later candidate passes the hard rules: the next dispatch takes
// that candidate at once. Otherwise the dispatch waits as for `wait` (D-221).
import { LibraryError, type Clock, type IdSource } from "./library.ts";
import {
  chooseRoute,
  type CapacityEnd,
  MODEL_ROUTE_DECIDER,
  MODEL_ROUTE_DECISION_POINT,
  routeInputHash,
  routeOutput,
  ROUTING_SETTINGS,
  type NoRoute,
  type Route,
  type RouteInput,
} from "./routing.ts";
import type {
  AgentRole,
  Json,
  Node,
  Run,
  RunOutcome,
  ServedTier,
  Store,
  StoreOps,
  UsageExhaustedCause,
} from "./store.ts";
import { readSetAsides, type SetAside } from "./closures.ts";
import { isProjectPaused } from "./project-pause.ts";
import { parseRunPrice, runCostUsd } from "./run-cost.ts";
import { RUN_TOKEN_HASH, runTokenExpiry } from "./run-tokens.ts";
import { isCloseTaskType, taskTypeFor, type TaskTypes } from "./task-types.ts";
import { VISUAL_CALL_PREFIX, VISUAL_CALL_TASK_TYPE } from "./visual-call.ts";

/** The limits a run is started with (ADR 0107). Recorded in `runs.budget`. */
export interface RunLimits {
  maxTurns: number;
  maxMinutes: number;
  maxUsd: number;
}

export type RoleRunLimits = Record<AgentRole, RunLimits>;

/**
 * The rehearsal limits (D-185, ADR 0106 section 6). The runner reads each role's limits from its
 * bot file (contracts/bots/, `limits`); this copy is for tests, and
 * src/adapters/contracts-file/bot-files.test.ts keeps the bot files equal to it, so a spend cap
 * never changes in one place only.
 */
export const REHEARSAL_RUN_LIMITS: RoleRunLimits = {
  developer: { maxTurns: 100, maxMinutes: 50, maxUsd: 5 },
  // The Designer on MiniMax M3 (D-527) needs more turns than 100 for a full design item (D-571).
  designer: { maxTurns: 200, maxMinutes: 50, maxUsd: 5 },
  // QA's review with the browser (D-480, ADR 0119 slice 5e): 80 turns and 30 minutes.
  qa: { maxTurns: 80, maxMinutes: 30, maxUsd: 2 },
  council: { maxTurns: 40, maxMinutes: 20, maxUsd: 3 },
  // Triage on Kimi K2.6 (D-531, D-532): 30 minutes, after its first run took 16 of 20.
  triage: { maxTurns: 40, maxMinutes: 30, maxUsd: 3 },
};

/** Up to 3 Developer agents at once per project (spec section 2). */
export const DEVELOPER_RUNS_PER_PROJECT = 3;

/** What a dispatch asks for. It names no model: the run's route does (ADR 0114 section 2). */
export interface DispatchRequest {
  nodeId: string;
  /** Stored as the run's `bot`. */
  role: AgentRole;
  runtime: string;
  botVersion: string;
  agentId?: string | null;
  /** The pull request's current head commit. Required for QA. */
  headSha?: string | null;
  /** Required for QA. */
  prNumber?: number | null;
  parentRunId?: string | null;
  /**
   * Required for the Council, refused for every other role: the topic key of the question the
   * run answers (src/core/council.ts, D-228). Stored as the run's `questionTopic`.
   */
  questionTopic?: string | null;
  /**
   * A task type other than the role's default, which the role's bot file must allow (ADR 0114
   * section 1). The close-only run asks for its role's close task type (D-318), and the Council's
   * call on a visual approval for `council:visual`, which goes with its question's topic (D-270).
   */
  taskType?: string | null;
}

export type DispatchRefusal =
  | "kill_switch"
  /** Didi paused the item's project (ADR 0129). */
  | "project_paused"
  /** Didi closed its plan or archived its project (ADR 0134). */
  | SetAside
  | "usage_exhausted_wait"
  | "qa_duplicate"
  | "item_has_active_run"
  | "developer_limit"
  | "cluster_limit_unset"
  | "cluster_full"
  /** A close run for this pull request was already started on the item (D-318). */
  | "close_already_run"
  | "no_route";

/** The run's state API token as the core sees it: only its SHA-256 hash (src/core/run-tokens.ts). */
export interface RunCredential {
  tokenHash: string;
}

/**
 * A refused dispatch wrote nothing. `qa_newer_head`: the pull request has an active QA run on an
 * older head. The runner cancels those runs, records their end, and dispatches again. `no_route`:
 * no policy candidate passed the hard rules, or the routing settings are malformed; `noRoute`
 * says why, for the runner's alert.
 */
export type DispatchResult =
  | { admitted: true; run: Run }
  | { admitted: false; reason: Exclude<DispatchRefusal, "no_route"> }
  | { admitted: false; reason: "no_route"; noRoute: NoRoute }
  | { admitted: false; reason: "qa_newer_head"; cancelRunIds: string[] };

/** Token counts as the runtime reports them. Cached input is kept apart from uncached (D-185). */
export interface RunTokens {
  /** Input read without the cache, not counting cache writes. */
  uncachedInput: number;
  /** Input read from the cache. */
  cachedInput: number;
  /** Input written to the cache, where the provider reports it. */
  cacheWriteInput?: number;
  output: number;
}

/**
 * What a runtime reports at a run's end. It carries no `costUsd`: the core works that out from the
 * tokens and the run's recorded price (src/core/run-cost.ts). The runtime's own figure is
 * `reportedCostUsd`.
 */
export interface RunReport {
  outcome: RunOutcome;
  turns: number | null;
  minutes: number | null;
  tokens: RunTokens | null;
  transcriptRef?: string | null;
  /** Required with `usage_exhausted`, refused with any other outcome. */
  usageExhaustedCause?: UsageExhaustedCause | null;
  /** The provider's retry-after, only with `usage_exhausted`. */
  retryAfterSeconds?: number | null;
  // What the runtime measured about the route (ADR 0114 sections 2, 8 and 9). Each is null or
  // left out when the runtime could not report it.
  /** The tier the provider's responses reported: one tier, or `mixed`. */
  serviceTierServed?: ServedTier | null;
  /** Flex capacity rejections the runtime retried inside the run. */
  capacityRetries?: number | null;
  /** The whole seconds the runtime waited on those retries. */
  capacityWaitSeconds?: number | null;
  firstTokenMs?: number | null;
  /** The runtime's own cost figure. */
  reportedCostUsd?: number | null;
}

/** A node whose latest run ended `usage_exhausted`: its dispatch waits (ADR 0106 section 6). */
export interface QueuedDispatch {
  runId: string;
  cause: UsageExhaustedCause;
  /** When it may be dispatched again; null while the wait setting is missing. */
  resumeAt: Date | null;
  /** True once the wait has passed, or at once when the next candidate applies. */
  ready: boolean;
  /**
   * True after a capacity end when the policy says `next_candidate` and a later candidate passes
   * the hard rules: the next dispatch takes it without waiting (ADR 0114 section 5).
   */
  nextCandidate: boolean;
}

/** The Flex capacity bounds a run is started with (ADR 0114 section 9, migration 0007). */
export interface RunCapacityLimits {
  /** How many Flex capacity rejections one run retries. 0 means none. */
  flexCapacityRetries: number;
  /** How many requests the run's proxy lets through after a 429 before it answers 403. */
  maxRejectedModelRequests: number;
}

export const CAPACITY_SETTINGS = {
  flexCapacityRetries: "flex_capacity_retries",
  maxRejectedModelRequests: "max_rejected_model_requests",
} as const;

export interface RunsOptions {
  store: Store;
  clock: Clock;
  ids: IdSource;
  limits: RoleRunLimits;
  /**
   * Limits by task type, from the bot files' `task_limits`, for a task type whose runs are not
   * sized like its role's: the close runs (D-318). A close run with no entry here is refused.
   */
  taskLimits?: Readonly<Record<string, RunLimits>>;
  /** The task types at the spec version (contracts/task-types.yaml). */
  taskTypes: TaskTypes;
}

/**
 * The limits a run of `role` and `taskType` is started with: the task type's own when the bot
 * file gives them, else the role's. A close run needs its own (D-318): it is never sized like
 * the role's work.
 */
export function limitsFor(
  options: Pick<RunsOptions, "limits" | "taskLimits">,
  role: AgentRole,
  taskType: string,
): RunLimits {
  const own = options.taskLimits?.[taskType];
  if (own) return own;
  if (isCloseTaskType(taskType)) {
    throw new LibraryError("A close run needs the limits of its task type");
  }
  return options.limits[role];
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

const isAmount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

async function positiveIntegerSetting(
  store: StoreOps,
  key: string,
): Promise<number | null> {
  const value = (await store.getSetting(key))?.value;
  return isCount(value) && value > 0 ? value : null;
}

/**
 * When a usage_exhausted run's dispatch may resume: the end plus the wait setting, or plus the
 * provider's retry-after if that is longer. Null when the wait setting is missing or invalid.
 */
export function usageResumeAt(run: Run, waitMinutes: number | null): Date | null {
  if (waitMinutes === null || run.endedAt === null) return null;
  const waitSeconds = Math.max(waitMinutes * 60, run.retryAfterSeconds ?? 0);
  return new Date(run.endedAt.getTime() + waitSeconds * 1000);
}

async function queuedDispatch(
  store: StoreOps,
  node: Node,
  taskTypes: TaskTypes,
  now: Date,
): Promise<QueuedDispatch | null> {
  const latest = (await store.listRuns({ nodeId: node.id })).at(-1);
  if (latest?.outcome !== "usage_exhausted" || !latest.usageExhaustedCause) return null;
  const waitMinutes = await positiveIntegerSetting(
    store,
    "usage_exhausted_wait_minutes",
  );
  const resumeAt = usageResumeAt(latest, waitMinutes);
  let nextCandidate = false;
  if (latest.usageExhaustedCause === "capacity" && isAgentRole(latest.bot)) {
    // The queued run's own task type, while its bot file still allows it.
    const taskType = taskTypes.roles[latest.bot].allowed.includes(latest.taskType)
      ? latest.taskType
      : null;
    const choice = chooseRoute(
      await routeInput(store, latest.bot, node, taskTypes, taskType),
    );
    nextCandidate = choice.routed && choice.route.afterCapacity === "next_candidate";
  }
  return {
    runId: latest.id,
    cause: latest.usageExhaustedCause,
    resumeAt,
    ready: nextCandidate || (resumeAt !== null && now.getTime() >= resumeAt.getTime()),
    nextCandidate,
  };
}

const AGENT_ROLES: readonly string[] = [
  "developer",
  "qa",
  "designer",
  "council",
  "triage",
];
const isAgentRole = (bot: string): bot is AgentRole => AGENT_ROLES.includes(bot);

/**
 * The run capacity bounds from settings. A missing or bad setting refuses the start before
 * anything is written, and the error names the setting, never its value.
 */
export async function runCapacityLimits(store: StoreOps): Promise<RunCapacityLimits> {
  const retries = (await store.getSetting(CAPACITY_SETTINGS.flexCapacityRetries))
    ?.value;
  if (!isCount(retries)) {
    throw new LibraryError(
      `${CAPACITY_SETTINGS.flexCapacityRetries} must be a whole number of at least 0`,
    );
  }
  const rejected = await positiveIntegerSetting(
    store,
    CAPACITY_SETTINGS.maxRejectedModelRequests,
  );
  if (rejected === null) {
    throw new LibraryError(
      `${CAPACITY_SETTINGS.maxRejectedModelRequests} must be a whole number above 0`,
    );
  }
  return { flexCapacityRetries: retries, maxRejectedModelRequests: rejected };
}

/**
 * The capacity rules of ADR 0106 section 7 over the runs active now. QA comes first, so a
 * duplicate event is named as one and a newer head finds the run it replaces.
 */
export function admissionRefusal(
  request: DispatchRequest,
  node: Node,
  active: Run[],
  clusterLimit: number | null,
): Exclude<DispatchResult, { admitted: true } | { reason: "no_route" }> | null {
  if (request.role === "qa") {
    const samePullRequest = active.filter(
      (r) =>
        r.bot === "qa" &&
        r.projectId === node.projectId &&
        r.prNumber === request.prNumber,
    );
    if (samePullRequest.some((r) => r.headSha === request.headSha)) {
      return { admitted: false, reason: "qa_duplicate" };
    }
    if (samePullRequest.length > 0) {
      return {
        admitted: false,
        reason: "qa_newer_head",
        cancelRunIds: samePullRequest.map((r) => r.id),
      };
    }
  }
  if (active.some((r) => r.nodeId === node.id)) {
    return { admitted: false, reason: "item_has_active_run" };
  }
  if (
    request.role === "developer" &&
    active.filter((r) => r.bot === "developer" && r.projectId === node.projectId)
      .length >= DEVELOPER_RUNS_PER_PROJECT
  ) {
    return { admitted: false, reason: "developer_limit" };
  }
  if (clusterLimit === null) return { admitted: false, reason: "cluster_limit_unset" };
  if (active.length >= clusterLimit) return { admitted: false, reason: "cluster_full" };
  return null;
}

/** A Council question's topic key: `escalation:<id>` or `decision-reversed:<id>` (migration 0014). */
const QUESTION_TOPIC = /^[a-z][a-z-]*:[0-9a-f-]{36}$/;

function checkDispatchRequest(request: DispatchRequest): void {
  const topic = request.questionTopic ?? null;
  if (request.role === "council" && (topic === null || !QUESTION_TOPIC.test(topic))) {
    throw new LibraryError("A Council dispatch needs the topic key of its question");
  }
  if (request.role !== "council" && topic !== null) {
    throw new LibraryError("Only a Council dispatch names a question");
  }
  if (
    request.role === "council" &&
    (request.taskType === VISUAL_CALL_TASK_TYPE) !==
      (topic ?? "").startsWith(VISUAL_CALL_PREFIX)
  ) {
    throw new LibraryError(
      "A Council visual call has task type council:visual, and only it has",
    );
  }
  if (isCloseTaskType(request.taskType)) {
    if (request.role !== "developer" && request.role !== "designer") {
      throw new LibraryError("Only a Developer or Designer run closes a pull request");
    }
    if (!(isCount(request.prNumber) && request.prNumber > 0)) {
      throw new LibraryError("A close run needs its pull request number");
    }
  }
  if (request.role !== "qa") return;
  const prNumber = request.prNumber;
  if (!request.headSha || !(isCount(prNumber) && prNumber > 0)) {
    throw new LibraryError(
      "A QA dispatch needs its pull request number and head commit",
    );
  }
}

function checkRunReport(report: RunReport): void {
  for (const [name, value] of [
    ["turns", report.turns],
    ["retryAfterSeconds", report.retryAfterSeconds ?? null],
    ["capacityRetries", report.capacityRetries ?? null],
    ["capacityWaitSeconds", report.capacityWaitSeconds ?? null],
    ["firstTokenMs", report.firstTokenMs ?? null],
  ] as const) {
    if (value !== null && !isCount(value)) {
      throw new LibraryError(`${name} must be a whole number of at least 0`);
    }
  }
  for (const [name, value] of [
    ["minutes", report.minutes],
    ["reportedCostUsd", report.reportedCostUsd ?? null],
  ] as const) {
    if (value !== null && !isAmount(value))
      throw new LibraryError(`${name} must be at least 0`);
  }
  const served = report.serviceTierServed ?? null;
  if (served !== null && !SERVED_TIERS.includes(served)) {
    throw new LibraryError(
      "serviceTierServed must be standard, flex, priority or mixed",
    );
  }
  if (report.tokens) {
    const { uncachedInput, cachedInput, cacheWriteInput, output } = report.tokens;
    if (
      ![uncachedInput, cachedInput, output].every(isCount) ||
      (cacheWriteInput !== undefined && !isCount(cacheWriteInput))
    ) {
      throw new LibraryError("token counts must be whole numbers of at least 0");
    }
  }
  const exhausted = report.outcome === "usage_exhausted";
  if (exhausted !== Boolean(report.usageExhaustedCause)) {
    throw new LibraryError(
      "a usage_exhausted end names its cause, and no other end does",
    );
  }
  if (!exhausted && report.retryAfterSeconds != null) {
    throw new LibraryError("only a usage_exhausted end has a retry-after");
  }
}

const SERVED_TIERS: readonly ServedTier[] = ["standard", "flex", "priority", "mixed"];

/** Only the known counts, so nothing else a runtime adds is stored. */
function tokensJson(tokens: RunTokens): Json {
  const counts: { [key: string]: Json } = {
    uncachedInput: tokens.uncachedInput,
    cachedInput: tokens.cachedInput,
    output: tokens.output,
  };
  if (tokens.cacheWriteInput !== undefined)
    counts.cacheWriteInput = tokens.cacheWriteInput;
  return counts;
}

/**
 * The run's cost from its reported tokens and its recorded price (ADR 0114 sections 2 and 8).
 * Null when the runtime reported no tokens, or the run has no usable price: an end is still
 * recorded, and its token revoked, rather than refused over a cost that cannot be worked out.
 */
function costOf(run: Run, report: RunReport): number | null {
  if (!report.tokens) return null;
  const price = parseRunPrice(
    "model_price",
    run.modelPrice,
    run.serviceTierRequested,
    [],
  );
  if (!price) return null;
  return runCostUsd(price, report.tokens, report.serviceTierServed ?? null);
}

/** The run a dispatch records. `planDispatch` builds one with a planned id and never stores it. */
function newRun(
  id: string,
  node: Node,
  request: DispatchRequest,
  route: Route,
  budget: RunLimits,
  now: Date,
): Run {
  return {
    id,
    projectId: node.projectId,
    nodeId: node.id,
    bot: request.role,
    agentId: request.agentId ?? null,
    runtime: request.runtime,
    model: route.model,
    headSha: request.headSha ?? null,
    prNumber: request.prNumber ?? null,
    botVersion: request.botVersion,
    startedAt: now,
    endedAt: null,
    outcome: null,
    turns: null,
    minutes: null,
    costUsd: null,
    tokens: null,
    budget: { ...budget },
    parentRunId: request.parentRunId ?? null,
    transcriptRef: null,
    usageExhaustedCause: null,
    retryAfterSeconds: null,
    taskType: route.taskType,
    provider: route.provider,
    modelFamily: route.family,
    serviceTierRequested: route.tier,
    serviceTierServed: null,
    routingPolicyVersion: route.policyVersion,
    modelCatalogVersion: route.catalogVersion,
    capacityRetries: null,
    capacityWaitSeconds: null,
    firstTokenMs: null,
    reportedCostUsd: null,
    modelPrice: route.price,
    questionTopic: request.questionTopic ?? null,
  };
}

/**
 * What the route choice reads: the role's task type, the item's runs, the routing settings and,
 * when the item's latest run ended with a capacity end on the same task type, that run's route.
 */
async function routeInput(
  store: StoreOps,
  role: AgentRole,
  node: Node,
  taskTypes: TaskTypes,
  requestedTaskType?: string | null,
): Promise<RouteInput> {
  const value = async (key: string): Promise<Json> =>
    (await store.getSetting(key))?.value ?? null;
  const earlierRuns = await store.listRuns({ nodeId: node.id });
  const taskType = taskTypeFor(taskTypes, role, node.track, requestedTaskType);
  const latest = earlierRuns.at(-1);
  const capacityEnd: CapacityEnd | null =
    latest?.outcome === "usage_exhausted" &&
    latest.usageExhaustedCause === "capacity" &&
    latest.taskType === taskType
      ? {
          provider: latest.provider,
          model: latest.model,
          tier: latest.serviceTierRequested,
        }
      : null;
  return {
    role,
    taskType,
    earlierRuns,
    settings: {
      policy: await value(ROUTING_SETTINGS.policy),
      catalog: await value(ROUTING_SETTINGS.catalog),
      providers: await value(ROUTING_SETTINGS.providers),
      outputNeeds: await value(ROUTING_SETTINGS.outputNeeds),
    },
    ...(capacityEnd ? { capacityEnd } : {}),
  };
}

type Admitted = { admitted: true; node: Node; route: Route; routeInput: RouteInput };

/**
 * Every admission rule, read-only: the kill switch, the project's pause, what Didi closed, the
 * usage-exhausted wait, the capacity rules over the active runs plus `alsoActive`, and then the route choice (ADR 0114 section 5). Returns
 * the node and its route when admitted.
 */
async function admission(
  store: StoreOps,
  request: DispatchRequest,
  taskTypes: TaskTypes,
  now: Date,
  alsoActive: readonly Run[],
): Promise<Exclude<DispatchResult, { admitted: true }> | Admitted> {
  if ((await store.getSetting("kill_switch"))?.value === true) {
    return { admitted: false, reason: "kill_switch" };
  }
  const node = await store.getNode(request.nodeId);
  if (!node) throw new LibraryError(`No node ${request.nodeId}`);
  if (await isProjectPaused(store, node.projectId)) {
    return { admitted: false, reason: "project_paused" };
  }
  const setAside = await (await readSetAsides(store)).of(node);
  if (setAside !== null) return { admitted: false, reason: setAside };
  const queued = await queuedDispatch(store, node, taskTypes, now);
  if (queued && !queued.ready) {
    return { admitted: false, reason: "usage_exhausted_wait" };
  }
  // One close run per pull request on the item, whatever its end (D-318).
  if (
    isCloseTaskType(request.taskType) &&
    (await store.listRuns({ nodeId: node.id })).some(
      (r) => r.taskType === request.taskType && r.prNumber === request.prNumber,
    )
  ) {
    return { admitted: false, reason: "close_already_run" };
  }
  const refusal = admissionRefusal(
    request,
    node,
    [...(await store.listActiveRuns()), ...alsoActive],
    await positiveIntegerSetting(store, "agent_cluster_max_active_runs"),
  );
  if (refusal) return refusal;
  const input = await routeInput(
    store,
    request.role,
    node,
    taskTypes,
    request.taskType,
  );
  const choice = chooseRoute(input);
  if (!choice.routed) {
    return { admitted: false, reason: "no_route", noRoute: choice.noRoute };
  }
  return { admitted: true, node, route: choice.route, routeInput: input };
}

/** The id a planned run carries. It is never stored, so it cannot collide with a real run. */
export const plannedRunId = (nodeId: string, role: AgentRole): string =>
  `planned:${role}:${nodeId}`;

export function createRuns({
  store,
  clock,
  ids,
  limits,
  taskLimits,
  taskTypes,
}: RunsOptions) {
  /** The limits of the task type the run's route was chosen for. */
  const budgetOf = (role: AgentRole, { taskType }: Route): RunLimits =>
    limitsFor({ limits, ...(taskLimits ? { taskLimits } : {}) }, role, taskType);
  /**
   * Records how a run ended and revokes its state API token, in one transaction (ADR 0102:
   * ending a run revokes its token). Returns false, changing nothing, if the run had already
   * ended or does not exist. It never touches a counter: the P-03 rules decide those, and a
   * usage_exhausted end is not a failure (FR-11).
   */
  async function recordEnd(runId: string, report: RunReport): Promise<boolean> {
    checkRunReport(report);
    const endedAt = clock.now();
    return store.transaction(async (tx) => {
      const run = await tx.getRun(runId);
      const ended = await tx.endRun(runId, {
        endedAt,
        outcome: report.outcome,
        turns: report.turns,
        minutes: report.minutes,
        costUsd: run ? costOf(run, report) : null,
        tokens: report.tokens ? tokensJson(report.tokens) : null,
        transcriptRef: report.transcriptRef ?? null,
        usageExhaustedCause: report.usageExhaustedCause ?? null,
        retryAfterSeconds: report.retryAfterSeconds ?? null,
        serviceTierServed: report.serviceTierServed ?? null,
        capacityRetries: report.capacityRetries ?? null,
        capacityWaitSeconds: report.capacityWaitSeconds ?? null,
        firstTokenMs: report.firstTokenMs ?? null,
        reportedCostUsd: report.reportedCostUsd ?? null,
      });
      if (ended) await tx.revokeRunToken(runId, endedAt);
      return ended;
    });
  }

  return {
    /**
     * Decides whether a run may start now and, if so, records it with its role's limits and
     * its route, records the route as a P-11 decision (confidence 1: a rule decided), and stores
     * the hash of the run's state API token with its expiry (ADR 0102). The check and the inserts
     * are one transaction under the admission lock, so two dispatches can never both pass, and a
     * run never exists without its route or its token. A refusal writes nothing.
     */
    async dispatch(
      request: DispatchRequest,
      credential: RunCredential,
    ): Promise<DispatchResult> {
      checkDispatchRequest(request);
      if (!RUN_TOKEN_HASH.test(credential.tokenHash)) {
        throw new LibraryError("tokenHash must be a hex SHA-256");
      }
      return store.transaction(async (tx) => {
        await tx.lockRunAdmission();
        const now = clock.now();
        const admitted = await admission(tx, request, taskTypes, now, []);
        if (!admitted.admitted) return admitted;
        const { node, route } = admitted;
        const budget = budgetOf(request.role, route);
        const run = newRun(ids.next(), node, request, route, budget, now);
        await tx.insertRun(run);
        await tx.insertRunToken({
          tokenHash: credential.tokenHash,
          runId: run.id,
          role: request.role,
          projectId: node.projectId,
          expiresAt: runTokenExpiry(now, budget.maxMinutes),
          revokedAt: null,
        });
        await tx.insertDecisionPointRecord({
          id: ids.next(),
          projectId: node.projectId,
          nodeId: node.id,
          decisionPoint: MODEL_ROUTE_DECISION_POINT,
          deciderId: MODEL_ROUTE_DECIDER,
          inputHash: routeInputHash(admitted.routeInput),
          output: routeOutput(route, run.id),
          confidence: 1,
          recordedAt: now,
        });
        return { admitted: true, run };
      });
    },

    /**
     * The dry-run path (M2.4): the same admission rules as `dispatch`, and it writes nothing.
     * `planned` are runs this caller has already planned in the same pass; they count as
     * active, so a pass never plans past the Developer or cluster limit. An admitted plan
     * returns the run `dispatch` would record, route included, with a planned id
     * (`plannedRunId`), unsaved. No decision record is written.
     */
    async planDispatch(
      request: DispatchRequest,
      planned: readonly Run[] = [],
    ): Promise<DispatchResult> {
      checkDispatchRequest(request);
      const now = clock.now();
      const admitted = await admission(store, request, taskTypes, now, planned);
      if (!admitted.admitted) return admitted;
      const { node, route } = admitted;
      const id = plannedRunId(node.id, request.role);
      return {
        admitted: true,
        run: newRun(id, node, request, route, budgetOf(request.role, route), now),
      };
    },

    recordEnd,

    /**
     * Records an end the runner itself decided, with nothing measured: `cancelled` after it
     * stopped the run (the kill switch, D-202, or a start it could not record), `fail` when the
     * run never started. Same transaction and token revocation as `recordEnd`.
     */
    recordRunnerEnd(runId: string, outcome: "cancelled" | "fail"): Promise<boolean> {
      return recordEnd(runId, { outcome, turns: null, minutes: null, tokens: null });
    },

    /** The node's queued dispatch after a usage_exhausted end, or null if it is not queued. */
    async queuedDispatch(nodeId: string): Promise<QueuedDispatch | null> {
      const node = await store.getNode(nodeId);
      if (!node) throw new LibraryError(`No node ${nodeId}`);
      return queuedDispatch(store, node, taskTypes, clock.now());
    },
  };
}

export type Runs = ReturnType<typeof createRuns>;

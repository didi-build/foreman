// The reconcile pass (build plan M2.4, technical architecture section 2.5), in dry run and in live
// mode (D-329 slice 3, O-103). A plain function over an injected store, contracts, guards, clock,
// id source and GitHub reader (D-162). The reconcile flow (M3.1) calls it on the
// `reconcile_interval_minutes` schedule; the schedule and the Windmill execution count are the
// flow's, and the count is passed in here.
//
// One plan in both modes. The kill switch stops the pass first. Then the GitHub polling backstop,
// then steps 2 to 4 (release, dispatch, advance from evidence), each decided by the same code in
// both modes, so live mode and dry run cannot drift. Then the stall check and the clean-up
// candidates, which only report in both modes. The two modes differ only in what the plan writes:
// - In dry run (`dry_run` on or missing) the pass writes dry-run transition rows (mode `dry_run`)
//   through the library for each move it plans, and the node never changes. It also runs the
//   dry-run halves of the merge, staging and cancel steps below.
// - In live mode (`dry_run` false) the pass writes no transition row: a move whose guards pass is
//   reported `due`, and a dispatch admission allows is reported `planned`, as in dry run. The
//   reconcile flow then acts on that plan through the existing paths: each move through the
//   library with the same trigger and guards, and each run through the dispatch's start path
//   (flows/lib/reconcile-steps.ts), where admission decides again under its lock. The merge,
//   staging and cancel steps are the flow's live passes (flows/lib/live-passes.ts), not here.
// In both modes the pass writes the evidence the GitHub polling backstop records (`ci_run`,
// `merge_commit`), and in dry run the `merge_check` the merge step reads from GitHub (M3.3). The
// staging step reads the staging deploys the runner recorded itself (D-356, O-116) and records
// none. That is real evidence of what GitHub reports, recorded the same way as a webhook, and
// webhooks record it in dry run too (ADR 0113 sections 5 and 6). Recording a fact is not acting
// on it. The pass itself never inserts a run, starts an agent, records a dispatch, closes or opens
// a gate request, changes a counter or a setting, or sends anything: dispatch admission is
// evaluated with `runs.planDispatch`, which reads only. Cancels and the Council's stops (D-308,
// ./cancel.ts) are reported in dry run as what the step would do; nothing is cancelled or asked.
//
// Which contract moves each step uses comes from the contracts, never from a list here: release
// takes the moves out of a non-escalated state that requires a blocked reason (Blocked);
// dispatch takes the moves guarded by `agent_ready_not_on_hold`, the guard that says a node is
// ready for an agent, decided by the first-run check the flows also use (./ready-runs.ts), plans
// with no move QA's run on an item in review whose head QA has not run on (its review), decided by
// QA's check in the same module (N-80, O-104), and plans with no move the builder run of an item a
// fail move sent back (src/core/builder-runs.ts); advance from evidence takes the moves guarded by
// `ci_green_on_head`, the evidence section 2.5 step 4 names, except the moves on which the runner
// merges (guard `qa_verdict_independent_on_head`): those need the merge, so the merge step plans
// them through src/core/merge.ts, which also records GitHub's mergeable state as a fact. Which
// moves advance is ./advances.ts, which the ingest flow's check after CI's end and one item's
// advance share (flows/lib/ingest-delivery.ts, `advanceItem` in flows/lib/reconcile-steps.ts),
// and that advance plans one item with this pass's own step 4 (`planAdvance`, D-329 slice 4,
// O-104, O-128). The
// moves a staging check takes (guards `staging_check_on_merge_commit` and `staging_check_failed`)
// go through src/core/staging.ts, which reads the staging deploy the runner recorded when it made
// it (./staging-deploy.ts).
// The bot to dispatch is the owner of the state, from the contracts. The merge and the staging
// check are never done here: in live mode the reconcile flow runs the merge pass, the staging pass
// and the builder runs pass (flows/reconcile.ts, O-31, O-37, O-41).
// The pass is the safety net (D-274): a flow whose move makes an item ready starts its first run
// at once (flows/lib/ready-runs.ts), the run-end flow starts QA's run once a builder's report
// moves an item into review, and the ingest flow takes the advance once it records CI's end
// (O-128), so live mode's dispatch and advance steps find only what an event missed.
import {
  isTerminalState,
  type Contracts,
  type GuardCheck,
  type GuardRegistry,
  type TransitionContract,
} from "./contracts.ts";
import { createBuilderRuns } from "./builder-runs.ts";
import { CANCEL_GUARD, createCancels, type CancelStep } from "./cancel.ts";
import type { CouncilDiscussion } from "./council-cast.ts";
import type { GitHub } from "./github.ts";
import { pollRepository, type PollResult } from "./github-ingest.ts";
import {
  createLibrary,
  LibraryError,
  type Clock,
  type IdSource,
  type TransitionOutcome,
  type TransitionRequest,
} from "./library.ts";
import type { OutputSchema } from "./output-schema.ts";
import { createMerges } from "./merge.ts";
import {
  createRuns,
  type DispatchRefusal,
  type DispatchRequest,
  type RoleRunLimits,
  type RunLimits,
} from "./runs.ts";
import { createReadyRuns } from "./ready-runs.ts";
import { DISPATCH_GUARD } from "./run-start.ts";
import {
  ADVANCE_ACTOR,
  ADVANCE_GUARD,
  ADVANCE_TRIGGER,
  advanceMovesFor,
} from "./advances.ts";
import { createStaging, type StagingResult } from "./staging.ts";
import { qaHeadOf, stalledRuns, type StalledRun } from "./stalls.ts";
import type { AgentRole, GateRequest, Node, Run, Store, StoreOps } from "./store.ts";
import type { TaskTypes } from "./task-types.ts";

export { ADVANCE_GUARD, DISPATCH_GUARD };

const AGENT_ROLES: readonly AgentRole[] = [
  "developer",
  "qa",
  "designer",
  "council",
  "triage",
];

const ACTOR = ADVANCE_ACTOR;
const TRIGGER = ADVANCE_TRIGGER;

/**
 * What the core needs from a role's bot file (contracts/bots/, docs/bot-files.md). The model is
 * not here: each run's route names it (ADR 0114 section 5).
 */
export interface BotProfile {
  /** Recorded as the run's `runtime`: the bot file's agent image. */
  runtime: string;
  /** Recorded as the run's `bot_version`: the bot file's content hash. */
  botVersion: string;
  /**
   * The Council: the output schema of each question kind (D-228). Triage: its answer (M3.6).
   */
  outputSchemas?: Readonly<Record<string, OutputSchema>>;
  /**
   * The bot file declares the documentation lookup (`docs_lookup`, ADR 0119 slice 4b): the run's
   * end opens its site requests (slice 4c, ./docs-sites.ts).
   */
  docsLookup?: true;
  /**
   * QA only: the bot file declares the browser (`browser`, ADR 0119 slice 5c). The start of QA's
   * review then reads and checks the head's site (./qa-site.ts); without it, no site is read.
   */
  browser?: true;
  /**
   * The Council only: its discussion table (`discussion`, ADR 0119 slice 6a). The runner sends
   * each question's cast from it in the Council's task file (slice 6e, ./council.ts `taskFor`) and
   * checks the run's discussion against it (slice 6c, ./council-discussion.ts).
   */
  discussion?: CouncilDiscussion;
  /**
   * The secret path of each provider's key, by provider name, with the project placeholder still
   * in it (D-143). Only paths: the runner names them to Didi when a provider refuses a run's key
   * (N-125, D-568). A provider with no key is left out.
   */
  keyPaths?: Readonly<Record<string, string>>;
}

export interface ReconcileDeps {
  store: Store;
  contracts: Contracts;
  guards: GuardRegistry;
  clock: Clock;
  ids: IdSource;
  /** Read by the polling backstop and the merge step; the merge calls are made only in live mode. */
  github: GitHub;
  /** Logins of the Developer and Designer Apps (D-156), for the polling backstop. */
  appLogins: readonly string[];
  /** The runner App's slug (D-156), for the polling backstop. */
  runnerAppSlug: string;
  limits: RoleRunLimits;
  /** Limits by task type, from the bot files' `task_limits`: the close runs (D-318). */
  taskLimits?: Readonly<Record<string, RunLimits>>;
  bots: Record<AgentRole, BotProfile>;
  /** The task types at the spec version (contracts/task-types.yaml, ADR 0114 section 1). */
  taskTypes: TaskTypes;
}

export interface ReconcileInput {
  /** This month's Windmill executions, counted by the flow (D-167). Omit to skip the check. */
  windmillExecutionsThisMonth?: number;
}

/**
 * One transition the pass asked for, or found due. `already_planned`: in dry run, an identical
 * dry-run row exists. `due`: in live mode, the guards pass now and nothing was written; the
 * reconcile flow asks the library for the move (flows/lib/reconcile-steps.ts).
 */
export interface MovePlan {
  nodeId: string;
  fromState: string;
  toState: string;
  outcome: TransitionOutcome | "already_planned" | "due";
  reason?: string;
  guardReport: GuardCheck[];
  transitionId?: string;
}

export type DispatchPlanOutcome =
  /** Admission passed: the dispatch would start. Nothing was inserted. */
  | "planned"
  /** Admission refused it; `reason` says why. */
  | "refused"
  /** The dispatch move's guards fail, so nothing is dispatched. */
  | "guard_failed"
  /** Queued after `usage_exhausted` and its wait has not passed. */
  | "waiting"
  /** On hold, not agent-ready, or escalated (schema invariant 6). */
  | "not_dispatchable"
  /** A QA dispatch needs a head commit, and no `ci_run` names one. */
  | "no_head"
  /** The state's owner is not an agent role. */
  | "no_role";

export interface DispatchPlan {
  nodeId: string;
  state: string;
  role: AgentRole | null;
  outcome: DispatchPlanOutcome;
  reason?: DispatchRefusal | "qa_newer_head" | string;
  /** The run `dispatch` would record (planned id, never stored), when planned. */
  run?: Run;
  /** When a queued dispatch may resume. */
  resumeAt?: Date | null;
  /** The dry-run transition of the dispatch move, when one was planned. */
  transition?: MovePlan;
  /**
   * QA's dispatch only: its failed runs on the head (D-516), which the live step counts toward
   * `failure` before it starts the run (flows/lib/reconcile-steps.ts).
   */
  failedRunIds?: string[];
}

/** A ready node that was already ready one interval ago and still has no run (section 2.5 step 3). */
export interface NotRunningAttentionItem {
  kind: "not_running";
  nodeId: string;
  state: string;
  readySince: Date;
  /** What this pass decided for it. */
  dispatch: DispatchPlanOutcome;
  reason?: string;
}

/**
 * A node in Verifying on staging with no staging deploy recorded for longer than
 * `staging_deploy_attention_after_minutes` (D-225, O-40).
 */
export interface StagingDeployWaitAttentionItem {
  kind: "staging_deploy_wait";
  nodeId: string;
  state: string;
  waitingSince: Date;
  waitedMinutes: number;
  limitMinutes: number;
}

export type AttentionItem = NotRunningAttentionItem | StagingDeployWaitAttentionItem;

export interface AdvancePlan extends MovePlan {
  /** The dispatch of the next state's owner (QA), evaluated only when the move is planned. */
  dispatch?: DispatchPlan;
}

/** An active run with no activity within its budget window (report only, ./stalls.ts). */
export type Stall = StalledRun;

/**
 * A gate request the pass would close (D-199): `cancelled` when its node is Done, `expired` when
 * it has waited unanswered for `gate_request_expiry_days`. Dry run reports it and closes nothing.
 */
export interface GateCleanupCandidate {
  gateRequestId: string;
  projectId: string;
  topicKey: string;
  nodeId: string | null;
  reason: "node_done" | "expired";
  closeAs: "cancelled" | "expired";
}

export interface PollReport {
  repo: string;
  results: PollResult[];
  /** Set when the GitHub reader failed; the pass goes on with the other steps. */
  error?: string;
}

export interface ExecutionLimits {
  monthlyLimit: number;
  /** The share of the limit, in percent, at which Didi is alerted. */
  alertPercent: number;
}

export interface ExecutionAlert extends ExecutionLimits {
  count: number;
  /** The count at which the alert is raised. */
  threshold: number;
  alert: boolean;
}

export interface ReconcileReport {
  /**
   * `dry_run` while the `dry_run` setting is on or missing; `live` when it is false, and the
   * reconcile flow then acts on the plan.
   */
  mode: "dry_run" | "live";
  /** Why the pass did nothing, or null when it ran. */
  stopped: "kill_switch" | null;
  at: Date;
  specVersion: string;
  polls: PollReport[];
  releases: MovePlan[];
  dispatches: DispatchPlan[];
  attention: AttentionItem[];
  advances: AdvancePlan[];
  /**
   * The merge moves (In QA review to Verifying on staging) the pass planned or found blocked. In
   * dry run only; in live mode the reconcile flow's merge pass takes them (M3.3).
   */
  merges: MovePlan[];
  /**
   * The items in Verifying on staging: whether the runner has recorded a deploy covering each
   * merge commit (O-116), and the dry-run row of the move a recorded staging check or failed
   * deploy calls for. In dry run only; in live mode the reconcile flow's staging pass checks them
   * (M3.4).
   */
  staging: StagingResult[];
  /** Report only, in both modes. */
  stalls: Stall[];
  /** Report only, in both modes: closing a request is the gate lifecycle (M4.1). */
  gateCleanup: GateCleanupCandidate[];
  /**
   * The cancels and Council stops still to act on (D-308, ./cancel.ts): in dry run, what the
   * step would cancel. Nothing is written for them. Empty in live mode, where the reconcile
   * flow's cancel pass takes them.
   */
  cancels: CancelStep[];
  executions: ExecutionAlert | null;
  /** Settings the pass needed and could not read, with what it did instead. */
  problems: string[];
}

/** The D-167 values, also seeded by migration 0001. Used only while a setting is missing. */
export const DEFAULT_EXECUTION_LIMITS: ExecutionLimits = {
  monthlyLimit: 1000,
  alertPercent: 80,
};

/**
 * Whether this month's Windmill executions call for the alert to Didi (D-167, P-21): at or
 * above `alertPercent` of `monthlyLimit`, so 800 of 1,000 with the defaults.
 */
export function executionAlert(count: number, limits: ExecutionLimits): ExecutionAlert {
  if (!Number.isInteger(count) || count < 0) {
    throw new LibraryError("The execution count must be a whole number of at least 0");
  }
  const threshold = Math.ceil((limits.monthlyLimit * limits.alertPercent) / 100);
  return { ...limits, count, threshold, alert: count >= threshold };
}

async function positiveNumberSetting(
  store: StoreOps,
  key: string,
): Promise<number | null> {
  const value = (await store.getSetting(key))?.value;
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

/** The execution limit and alert percent from settings, with the D-167 values when missing. */
export async function readExecutionLimits(
  store: StoreOps,
  problems: string[] = [],
): Promise<ExecutionLimits> {
  const limit = await positiveNumberSetting(store, "windmill_monthly_execution_limit");
  const percent = await positiveNumberSetting(store, "windmill_alert_percent");
  if (limit === null) {
    problems.push(
      "windmill_monthly_execution_limit is missing or invalid: used 1000 (D-167)",
    );
  }
  if (percent === null || percent > 100) {
    problems.push("windmill_alert_percent is missing or invalid: used 80 (D-167)");
  }
  return {
    monthlyLimit: limit ?? DEFAULT_EXECUTION_LIMITS.monthlyLimit,
    alertPercent:
      percent !== null && percent <= 100
        ? percent
        : DEFAULT_EXECUTION_LIMITS.alertPercent,
  };
}

const roleOf = (name: string | undefined | null): AgentRole | null => {
  const lower = name?.toLowerCase();
  return AGENT_ROLES.find((role) => role === lower) ?? null;
};

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().every((id, i) => id === [...b].sort()[i]);

const MINUTE = 60_000;

/**
 * The pass's planning of a move and a dispatch, shared by the pass and by the called flow that
 * advances one item on its event (`planAdvance`, flows/advance-item.ts), so the two cannot drift.
 * `live` is the mode: in live mode a move whose guards pass is `due` and nothing is written.
 */
function createPlanner(deps: ReconcileDeps, live: boolean) {
  const { store, contracts } = deps;
  const library = createLibrary(deps);
  const runs = createRuns(deps);
  const stateOf = (name: string) =>
    Object.hasOwn(contracts.states, name) ? contracts.states[name] : undefined;

  /**
   * Asks the library for one move, skipping a dry-run row identical to the node's latest
   * transition: same from and to state, same spec version, same evidence ids, written since the
   * node entered its state. An unchanged plan therefore writes one row, however many passes see
   * it; a change in the evidence the guards relied on writes a new one. In live mode it writes
   * nothing: a move whose guards pass is `due`, for the reconcile flow to ask for.
   */
  async function requestMove(node: Node, toState: string): Promise<MovePlan> {
    const request: TransitionRequest = {
      nodeId: node.id,
      toState,
      trigger: TRIGGER,
      actor: ACTOR,
    };
    const base = { nodeId: node.id, fromState: node.state, toState };
    const check = await library.checkTransition(request);
    if (check.outcome !== "allowed") {
      return {
        ...base,
        outcome: check.outcome,
        reason: check.reason,
        guardReport: check.guardReport,
      };
    }
    if (live) return { ...base, outcome: "due", guardReport: check.guardReport };
    const latest = (await store.listTransitions(node.id)).at(-1);
    if (
      latest &&
      latest.mode === "dry_run" &&
      latest.fromState === node.state &&
      latest.toState === toState &&
      latest.specVersion === contracts.version &&
      latest.at.getTime() >= node.stateSince.getTime() &&
      sameIds(latest.evidenceIds, check.evidenceIds)
    ) {
      return {
        ...base,
        outcome: "already_planned",
        guardReport: check.guardReport,
        transitionId: latest.id,
      };
    }
    const result = await library.requestTransition(request);
    return {
      ...base,
      outcome: result.outcome,
      reason: result.reason,
      guardReport: result.guardReport,
      transitionId: result.transitionId,
    };
  }

  // Runs this pass planned. They count as active for admission, so the limits hold.
  const planned: Run[] = [];

  /**
   * Admission for a run of `role` on the node, read only. A QA run names its pull request and
   * head commit: `qa` when the caller read them (QA's run in review), else the newest `ci_run`
   * (`qaHeadOf`).
   */
  async function planDispatch(
    node: Node,
    role: AgentRole,
    qa?: {
      prNumber: number;
      headSha: string;
      failedRunIds?: string[];
    },
  ): Promise<DispatchPlan> {
    const plan: DispatchPlan = {
      nodeId: node.id,
      state: node.state,
      role,
      outcome: "planned",
    };
    const { runtime, botVersion } = deps.bots[role];
    const request: DispatchRequest = { nodeId: node.id, role, runtime, botVersion };
    if (role === "qa") {
      const head = qa ?? (await qaHeadOf(store, node.id));
      if (!head) return { ...plan, outcome: "no_head" };
      request.prNumber = head.prNumber;
      request.headSha = head.headSha;
    }
    const result = await runs.planDispatch(request, planned);
    if (!result.admitted) return { ...plan, outcome: "refused", reason: result.reason };
    planned.push(result.run);
    return {
      ...plan,
      run: result.run,
      ...(qa?.failedRunIds ? { failedRunIds: [...qa.failedRunIds] } : {}),
    };
  }

  /** Step 4 for one node: each advance move, then the dispatch of the next state's owner (QA). */
  async function planAdvances(node: Node): Promise<AdvancePlan[]> {
    const plans: AdvancePlan[] = [];
    for (const move of advanceMovesFor(contracts, node)) {
      const advance: AdvancePlan = await requestMove(node, move.to);
      if (
        advance.outcome === "planned" ||
        advance.outcome === "already_planned" ||
        advance.outcome === "due"
      ) {
        const role = roleOf(stateOf(move.to)?.owner);
        advance.dispatch = role
          ? await planDispatch(node, role)
          : { nodeId: node.id, state: node.state, role, outcome: "no_role" };
      }
      plans.push(advance);
    }
    return plans;
  }

  return { requestMove, planDispatch, planAdvances };
}

/**
 * One item's advance from evidence in live mode, with the pass's own step 4 (`planAdvances`):
 * each advance move due, and QA's dispatch admission would allow. Writes nothing. `advanceItem`
 * (flows/lib/reconcile-steps.ts) acts on it as the reconcile flow acts on the pass's plan, in the
 * ingest flow and the called flow `f/foreman/advance_item`. Empty for a node with no advance
 * move, or none.
 */
export async function planAdvance(
  deps: ReconcileDeps,
  nodeId: string,
): Promise<AdvancePlan[]> {
  const node = await deps.store.getNode(nodeId);
  return node ? createPlanner(deps, true).planAdvances(node) : [];
}

/** Runs one reconcile pass in dry run and returns what it planned. */
export async function reconcile(
  deps: ReconcileDeps,
  input: ReconcileInput = {},
): Promise<ReconcileReport> {
  const { store, contracts, clock } = deps;
  const library = createLibrary(deps);
  const runs = createRuns(deps);
  const builderRuns = createBuilderRuns(deps);
  const ready = createReadyRuns(deps);
  const now = clock.now();
  const problems: string[] = [];
  const report: ReconcileReport = {
    mode: "dry_run",
    stopped: null,
    at: now,
    specVersion: contracts.version,
    polls: [],
    releases: [],
    dispatches: [],
    attention: [],
    advances: [],
    merges: [],
    staging: [],
    stalls: [],
    gateCleanup: [],
    cancels: [],
    executions: null,
    problems,
  };

  if (input.windmillExecutionsThisMonth !== undefined) {
    report.executions = executionAlert(
      input.windmillExecutionsThisMonth,
      await readExecutionLimits(store, problems),
    );
  }

  // Step 1. The kill switch stops everything, the polling backstop included.
  if ((await store.getSetting("kill_switch"))?.value === true) {
    report.stopped = "kill_switch";
    return report;
  }
  // A missing setting means dry run, as in the library. The plan below is the same in both modes;
  // only what it writes differs.
  const live = (await store.getSetting("dry_run"))?.value === false;
  if (live) report.mode = "live";

  const stateOf = (name: string) =>
    Object.hasOwn(contracts.states, name) ? contracts.states[name] : undefined;
  const movesFrom = (node: Node): TransitionContract[] =>
    contracts.transitions.filter(
      (move) =>
        !move.escalation &&
        move.from === node.state &&
        (!move.tracks || (node.track !== null && move.tracks.includes(node.track))),
    );
  /** A state with no way out except escalation: Done. */
  const isTerminal = (state: string): boolean => isTerminalState(contracts, state);

  const nodes = await store.listNodes({});
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const projectIds = [...new Set(nodes.map((n) => n.projectId))];

  // The polling backstop (ADR 0113 section 6), before the steps that read evidence. One poll
  // per repository with dispatched work.
  const repos = new Set<string>();
  for (const projectId of projectIds) {
    const project = await store.getProject(projectId);
    if (project && (await store.listDispatches({ repo: project.repo })).length > 0) {
      repos.add(project.repo);
    }
  }
  for (const repo of [...repos].sort()) {
    try {
      report.polls.push({ repo, results: await pollRepository(deps, repo) });
    } catch {
      report.polls.push({ repo, results: [], error: "poll_failed" });
    }
  }

  const planner = createPlanner(deps, live);
  const { requestMove, planDispatch } = planner;

  /**
   * Step 3 for a node in a ready state: the first-run check the flows also use
   * (./ready-runs.ts), then admission, then the dispatch move's dry-run row (or `due`).
   */
  async function planFirstRun(node: Node): Promise<DispatchPlan> {
    const check = await ready.checkNode(node);
    if (check.due) {
      const plan = await planDispatch(node, check.role);
      if (plan.outcome === "planned")
        plan.transition = await requestMove(node, check.toState);
      return plan;
    }
    const base = { nodeId: node.id, state: node.state, role: check.role };
    switch (check.reason) {
      case "no_role":
        return { ...base, outcome: "no_role" };
      case "waiting":
        return {
          ...base,
          outcome: "waiting",
          reason: check.cause,
          resumeAt: check.resumeAt,
        };
      case "guard_failed":
        return {
          ...base,
          outcome: "guard_failed",
          reason: check.failedGuards.join(", "),
        };
      default:
        // `not_dispatchable`. The step skips nodes with an active run and nodes not in a ready
        // state before it asks, so no other reason reaches here.
        return { ...base, outcome: "not_dispatchable" };
    }
  }

  /**
   * Step 3 for a node in review (N-80, O-104): QA's next run on its head, by the check the
   * run-end flow also uses (./ready-runs.ts), then admission. QA's run has no move. Null when
   * nothing is due: QA has run on the head, CI is not green there, or there is no head.
   */
  async function planQaRun(node: Node): Promise<DispatchPlan | null> {
    const check = await ready.qaCheckNode(node);
    if (check.due) return planDispatch(node, "qa", check);
    const base = { nodeId: node.id, state: node.state, role: "qa" as const };
    if (check.reason === "waiting") {
      return {
        ...base,
        outcome: "waiting",
        reason: check.cause,
        resumeAt: check.resumeAt,
      };
    }
    if (check.reason === "not_dispatchable")
      return { ...base, outcome: "not_dispatchable" };
    return null;
  }

  // Step 2. Release: each Blocked node whose guards for the move to Ready pass.
  for (const node of nodes) {
    const state = stateOf(node.state);
    if (!state?.requiresBlockedReason || state.escalated) continue;
    // The cancel's move into Cancelled is its own step's (D-308), never a release.
    for (const move of movesFrom(node).filter((m) => !m.guards.includes(CANCEL_GUARD)))
      report.releases.push(await requestMove(node, move.to));
  }

  // Step 3. Dispatch: each node ready for an agent with no active run, each node in review whose
  // QA run on its head is due (N-80, O-104), each node queued after `usage_exhausted` once its
  // wait has passed, each node a failed QA round or staging check sent back to its building
  // state with no builder run since, and each node whose builder run ended `fail`, `timeout` or
  // `cancelled` (src/core/builder-runs.ts, D-413).
  const intervalMinutes = await positiveNumberSetting(
    store,
    "reconcile_interval_minutes",
  );
  if (intervalMinutes === null) {
    problems.push(
      "reconcile_interval_minutes is missing or invalid: no attention list",
    );
  }
  const activeNodeIds = new Set((await store.listActiveRuns()).map((r) => r.nodeId));
  for (const node of nodes) {
    if (stateOf(node.state)?.escalated || activeNodeIds.has(node.id)) continue;
    // In review, QA's check decides alone, its resume after `usage_exhausted` included, so the
    // item is planned once.
    if (ready.ownerRole(node) === "qa") {
      const plan = await planQaRun(node);
      if (plan) report.dispatches.push(plan);
      continue;
    }
    const dispatchMove = ready.dispatchMoveOf(node);
    const latestRun = (await store.listRuns({ nodeId: node.id })).at(-1);
    // A Council run queued after `usage_exhausted` is the Council pass's to run again, for its
    // question (./council.ts counts it as no attempt, and admission holds the wait): a dispatch
    // here would have no question to name, and the dispatch refuses one without it (O-103).
    const queuedBot =
      latestRun?.outcome === "usage_exhausted" && latestRun.bot !== "council"
        ? latestRun.bot
        : null;
    // A builder run due with no move: the item came back from a failed QA round or staging
    // check (O-41), or its builder run ended `fail`, `timeout` or `cancelled` (D-413). It is
    // planned like a queued dispatch.
    const builderRun = dispatchMove ? null : await builderRuns.checkNode(node);
    const builderRole = builderRun?.due ? builderRun.role : null;
    if (!dispatchMove && queuedBot === null && builderRole === null) continue;

    const role = builderRole ?? roleOf(queuedBot);
    let plan: DispatchPlan;
    if (dispatchMove) {
      plan = await planFirstRun(node);
    } else if (role === null) {
      plan = { nodeId: node.id, state: node.state, role, outcome: "no_role" };
    } else if (!library.canDispatch(node)) {
      plan = { nodeId: node.id, state: node.state, role, outcome: "not_dispatchable" };
    } else {
      const queued = await runs.queuedDispatch(node.id);
      plan =
        queued && !queued.ready
          ? {
              nodeId: node.id,
              state: node.state,
              role,
              outcome: "waiting",
              reason: queued.cause,
              resumeAt: queued.resumeAt,
            }
          : await planDispatch(node, role);
    }
    report.dispatches.push(plan);

    // Ready at the previous pass (one interval ago) and still not running: in dry run that is
    // every ready node older than one interval, since nothing is started. In live mode the
    // previous pass, or the flow that made it ready, should have started it, so the item is listed
    // even when this pass now starts it.
    const waiting = plan.outcome === "waiting" || plan.outcome === "not_dispatchable";
    if (
      dispatchMove &&
      !waiting &&
      intervalMinutes !== null &&
      now.getTime() - node.stateSince.getTime() >= intervalMinutes * MINUTE
    ) {
      report.attention.push({
        kind: "not_running",
        nodeId: node.id,
        state: node.state,
        readySince: node.stateSince,
        dispatch: plan.outcome,
        ...(plan.reason ? { reason: plan.reason } : {}),
      });
    }
  }

  // Step 4. Advance from evidence: the moves guarded by CI green on the head, then the dispatch
  // of the next state's owner (QA). The called flow `f/foreman/advance_item` plans one item the
  // same way (`planAdvance`).
  for (const node of nodes) report.advances.push(...(await planner.planAdvances(node)));
  if (!live) {
    // Step 4, the merge moves, in dry run: a node whose QA passed on its head merges, or, when its
    // PR is merged already, records the move. The merge step reads the PR and records its mergeable
    // state on the head (a fact, like the polling backstop), then plans the move as a dry-run row.
    // It merges nothing and opens no gate request. In live mode the merge pass takes these
    // (flows/lib/live-passes.ts, M3.3).
    const merges = createMerges(deps);
    for (const node of nodes) {
      if (stateOf(node.state)?.escalated) continue;
      const move = merges.mergeMoveFor(node);
      if (!move) continue;
      const base = { nodeId: node.id, fromState: node.state, toState: move.to };
      let inspected;
      try {
        inspected = await merges.inspect(node.id);
      } catch {
        report.merges.push({
          ...base,
          outcome: "rejected",
          reason: "github_read_failed",
          guardReport: [],
        });
        continue;
      }
      if (inspected.stop) {
        // Guards that fail before GitHub is read: the plan names them, and nothing is written.
        if (inspected.stop.reason === "guard_failed") {
          report.merges.push(await requestMove(node, move.to));
        } else {
          report.merges.push({
            ...base,
            outcome: inspected.stop.outcome,
            reason: inspected.stop.reason,
            guardReport: [],
          });
        }
        continue;
      }
      report.merges.push(await requestMove(node, move.to));
    }

    // Step 4 also says to dispatch the staging check once main has deployed to staging (M3.4). The
    // staging step reads the deploy the runner recorded on each merge commit when it deployed
    // (D-356, O-116); the deploy's own backstop is the reconcile flow's (flows/lib/live-passes.ts).
    // It runs no check (no checker in dry run); a check or failed deploy already recorded gets the
    // dry-run row of its move. A node that has waited past
    // `staging_deploy_attention_after_minutes` with no deploy recorded goes on the attention list
    // (D-225, O-40). In dry run only: in live mode the staging pass checks these items and lists
    // the waits (flows/lib/live-passes.ts, M3.4).
    const staging = createStaging({ ...deps, checker: null });
    for (const node of nodes) {
      if (stateOf(node.state)?.escalated || !staging.stagingMovesFor(node)) continue;
      report.staging.push(await staging.verify(node.id));
    }
    const stagingWaits = await staging.deployWaits(report.staging);
    if (stagingWaits.problem) problems.push(stagingWaits.problem);
    for (const wait of stagingWaits.waits) {
      report.attention.push({
        kind: "staging_deploy_wait",
        state: nodeById.get(wait.nodeId)?.state ?? "",
        ...wait,
      });
    }
  }

  // Step 5. Stall check: active runs with no activity within their budget window. Activity is
  // the run's start and any evidence recorded under the run. The same read-only check the daily
  // check reads (./stalls.ts, D-302).
  report.stalls = await stalledRuns(deps);

  // Step 6. Clean up (D-199). A newer request on the same topic already supersedes the older one
  // when it is opened (schema invariant 5). A request on a node that reached Done would be
  // cancelled, and one left unanswered for `gate_request_expiry_days` would expire. The pass only
  // reports them, in both modes; closing them, and reopening a still-needed request after expiry,
  // is the gate lifecycle (M4.1).
  const expiryDays = await positiveNumberSetting(store, "gate_request_expiry_days");
  for (const projectId of projectIds) {
    const open: GateRequest[] = await store.listOpenGateRequests(projectId);
    for (const gate of open) {
      const node = gate.nodeId ? nodeById.get(gate.nodeId) : undefined;
      const base = {
        gateRequestId: gate.id,
        projectId,
        topicKey: gate.topicKey,
        nodeId: gate.nodeId,
      };
      if (node && isTerminal(node.state)) {
        report.gateCleanup.push({ ...base, reason: "node_done", closeAs: "cancelled" });
      } else if (
        expiryDays !== null &&
        now.getTime() - gate.createdAt.getTime() >= expiryDays * 24 * 60 * MINUTE
      ) {
        report.gateCleanup.push({ ...base, reason: "expired", closeAs: "expired" });
      }
    }
  }

  // Cancels and the Council's stops (D-308): in dry run the step only reports what it would
  // cancel. In live mode the step would act, so it is left to the reconcile flow's cancel pass.
  if (!live) {
    const stops = createCancels(deps);
    for (const ideaId of await stops.pending()) {
      report.cancels.push(await stops.step(ideaId));
    }
  }

  // Step 7, the Linear mirror, is dropped (D-192). Step 8, the spend roll-up, is M4.5.
  return report;
}

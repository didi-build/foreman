// Builder runs due without a move (build plan M3.2, D-213, D-220, O-41). The dispatch move
// (`agent_ready_not_on_hold`) starts the first Developer or Designer run on an item. When QA fails
// a round, or the staging check or deploy fails, the fail move sends the item back to the building
// state (In development, Finishing design) and nothing moved it there by a dispatch, so no run
// would start. This finds such items, and the item whose builder run ended `usage_exhausted`, so
// the runner can start the run with no move (src/core/run-start.ts writes only the handle and a
// fresh `dispatch_record` on the item's one branch, D-220). It also reads why the item came back,
// for the run's input (src/core/task-input.ts). The fix round after a refused done report (O-43)
// or after an option capture refused for a reason the Designer caused (O-89) is due the same way:
// the role's latest run has a `failure_count` row, and the input shows why, the capture's with
// its fixed text from the runner's own table. When the screen lock refused the report (ADR 0120
// section 6.6, D-550), the input also names each changed screen and render from the lock's
// record on that head, with the lock's fixed finding and the changed area it measured.
//
// The next step's run (D-502). A forward move into a building state that is neither the dispatch
// move nor a fail move hands the item to the state's role for its next step, and nothing else
// starts that run: on the design track, Didi's approval into Finishing design (the only such move
// the contracts hold since ADR 0120 slice 5b, D-550). The run is due
// when the item's latest applied transition is such a move and no run of the role started since
// it. The dispatch move is left out because it starts its own run. The run's input is a first
// run's: the Designer's step comes from the item's state, with the option Didi approved (D-238,
// D-242).
//
// Which states and moves count comes from the contracts, never from a list of state names: the
// building state is one whose owner is a role that pushes a branch (Developer, Designer), and a
// fail move is a move into it guarded by `qa_failed_with_findings` (QA's fail, from a fail
// verdict, a visual comparison or screen lock that differs, D-252, or a PR that still carries
// option folders, D-259, widened by ADR 0120),
// `staging_check_failed` (the staging fail path) or `changes_requested_recorded` (Didi asked for
// changes to, or rejected, the design options: the move back to In design exploration, which the
// contract says carries Didi's words back into exploration, D-243 rule 5). Plain logic over an injected store, contracts,
// guards, clock and id source (D-162). It reads only: the runner starts the run through the
// dispatch flow, and admission (src/core/runs.ts) still decides, under its lock, with the kill
// switch, the limits and the usage-exhausted wait.
//
// A builder run that started and ended `fail` (a `bad_output` result included), `timeout`,
// `budget_exceeded` or `cancelled` is followed by another run of the same role on the same item
// (D-413, O-142, D-518), the way Triage and the Council get their re-run: the item's latest
// started run is the role's and ended so. A failed, timed-out or over-budget run counts one
// toward `failure` before the next run starts (`runFailed` in ./failures.ts, called by
// flows/lib/builder-runs.ts), so the third failure escalates, and an over-budget run at once:
// the escalation guard allows it for a run over budget in the current state (D-518). Such a run
// is due for its count even when the escalation is already due, since the count is what asks
// for the escalation; once counted, an escalation that is due starts nothing. A cancelled run
// (the kill switch's cancel pass, D-202) counts nothing and starts again once the switch is off,
// since admission refuses every run under it. A run that never started (no `dispatch_record`) is
// not this run: the start path handles it as before. Nothing is due on an item a cancel covers: Didi's cancel or the Council's stop standing on it or its idea,
// or a Council stop still waiting for Didi's word (./cancel.ts, D-308). A finished item (Done,
// Cancelled) is in no building state, and an escalated, held, stale or not agent-ready item is not
// dispatchable, so neither gets one.
import type { Contracts, GuardRegistry, TransitionContract } from "./contracts.ts";
import { visualApprovalTopic } from "./guards/design.ts";
import {
  readDeployRefusal,
  readQaVerdict,
  readVisualComparison,
} from "./guards/evidence.ts";
import { LOCK_GUARD } from "./guards/lock.ts";
import { OPTION_FOLDERS_GUARD, optionFoldersIn } from "./guards/options.ts";
import { askedDidiAbout, ideaOf, readCancelOn } from "./cancel.ts";
import { COUNCIL_TRIGGER, DIDI_TRIGGER } from "./escalations.ts";
import { captureRefusalKey, FAILED_RUN_OUTCOMES, failureCountKey } from "./failures.ts";
import { createLibrary, type Clock, type IdSource } from "./library.ts";
import { CAPTURE_REFUSAL_TEXT, DESIGNER_REFUSALS } from "./option-capture.ts";
import { LOCK_FINDING_TEXT, PIXEL_EXACT, screenLockRef } from "./screen-lock.ts";
import { QA_FAIL_GUARD } from "./run-reports.ts";
import { DISPATCH_GUARD } from "./run-start.ts";
import { ESCALATION_GUARD, STAGING_FAIL_GUARD } from "./staging.ts";
import type { AgentRole, Evidence, Json, Node, Store, Transition } from "./store.ts";
import { PUSHING_ROLES, type ChangedArea, type ReturnReason } from "./task-input.ts";

/** The guard of the move back to exploration after Didi asks for changes (contracts/machine-2). */
export const CHANGES_REQUESTED_GUARD = "changes_requested_recorded";

/** The guards that mark a move as one that sends the item back to be fixed. */
export const RETURN_GUARDS: readonly string[] = [
  QA_FAIL_GUARD,
  STAGING_FAIL_GUARD,
  CHANGES_REQUESTED_GUARD,
];

const ACTOR = { kind: "runner" as const, id: "dispatch" };

export interface BuilderRunsOptions {
  store: Store;
  contracts: Contracts;
  guards: GuardRegistry;
  clock: Clock;
  ids: IdSource;
}

/**
 * Why a builder run is due: `returned`, a fail move sent the item back and no run of the role
 * started since; `resumed`, the item's latest started run is the role's and ended
 * `usage_exhausted`, and admission then applies the wait (src/core/runs.ts); `refused`, the item's
 * latest started run is the role's, its done report was refused on its guards and counted toward
 * `failure` (P-03, M3.5, O-43), or option capture refused the options of its report for a reason
 * the Designer caused and counted it (O-89), so the fix round goes on, bounded by the escalation;
 * `failed`, the item's latest started run is the role's and ended `fail` or `timeout`, which the
 * runner counts toward `failure` before this run starts (D-413); `cancelled`, it ended
 * `cancelled`, which counts nothing (D-413); `next_step`, a forward move that is not the dispatch
 * move brought the item into its building state and no run of the role started since (D-502).
 */
export type BuilderRunCause =
  "returned" | "next_step" | "resumed" | "refused" | "failed" | "cancelled";

export type BuilderRunCheck =
  | {
      due: true;
      nodeId: string;
      role: AgentRole;
      cause: BuilderRunCause;
      /** With `failed` and `cancelled`: the run that ended so, which this run follows (D-413). */
      runId?: string;
    }
  | {
      due: false;
      nodeId: string;
      reason:
        | "no_node"
        /** Not a building state: its owner does not push a branch, or it has a dispatch move. */
        | "not_building"
        /** On hold, not agent-ready, or escalated (schema invariant 6). */
        | "not_dispatchable"
        /** A run on the item is active, of any role: a QA run still at work, say. */
        | "active_run"
        /** The guards allow the escalation: the item belongs to the Council, not to a new run. */
        | "escalation_due"
        /** After a failed, timed-out or cancelled run: a cancel covers the item (D-413, D-308). */
        | "cancel_stands"
        /** Not sent back since the role's last run, and that run did not end usage_exhausted. */
        | "not_due";
    };

const field = (value: Json | undefined, key: string): Json | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? value[key]
    : undefined;
const text = (value: Json | undefined): string | null =>
  typeof value === "string" && value !== "" ? value : null;
const whole = (value: Json | undefined): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** A changed area as the screen lock records it: four whole numbers, a box with some size. */
function areaOf(value: Json | undefined): ChangedArea | null {
  const x = whole(field(value, "x"));
  const y = whole(field(value, "y"));
  const width = whole(field(value, "width"));
  const height = whole(field(value, "height"));
  if (x === null || y === null || width === null || height === null) return null;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

export function createBuilderRuns(options: BuilderRunsOptions) {
  const { store, contracts } = options;
  const library = createLibrary(options);

  const stateOf = (name: string) =>
    Object.hasOwn(contracts.states, name) ? contracts.states[name] : undefined;
  const trackMatches = (move: TransitionContract, node: Node): boolean =>
    !move.tracks || (node.track !== null && move.tracks.includes(node.track));
  const escalationMove = contracts.transitions.find(
    (m) => m.escalation && m.from === "any" && m.guards.includes(ESCALATION_GUARD),
  );

  /** The building role of the node's state: its owner, when that role pushes a branch. */
  function buildingRole(node: Node): AgentRole | null {
    const owner = stateOf(node.state)?.owner?.toLowerCase();
    const role = PUSHING_ROLES.find((r) => r === owner) ?? null;
    if (!role) return null;
    // A state with a dispatch move (Ready for dev) is dispatched by that move, not here.
    const hasDispatchMove = contracts.transitions.some(
      (m) =>
        !m.escalation &&
        m.from === node.state &&
        m.guards.includes(DISPATCH_GUARD) &&
        trackMatches(m, node),
    );
    return hasDispatchMove ? null : role;
  }

  /**
   * The move that sent the node back into its current state, when the node's latest applied
   * transition is one: a fail move (a contract move into this state, for its track, guarded by a
   * return guard), or the way back out of an escalation (`to: return`, M3.5), after which the
   * work goes on where it was escalated from.
   */
  async function returnMove(node: Node): Promise<Transition | null> {
    const last = (await store.listTransitions(node.id))
      .filter((t) => t.mode === "applied")
      .at(-1);
    if (!last || last.toState !== node.state) return null;
    const isReturn = contracts.transitions.some(
      (m) =>
        m.from === last.fromState &&
        trackMatches(m, node) &&
        (m.escalation
          ? m.to === "return"
          : m.to === last.toState && m.guards.some((g) => RETURN_GUARDS.includes(g))),
    );
    return isReturn ? last : null;
  }

  /**
   * The forward move that handed the node to its state's role, when the node's latest applied
   * transition is one (D-502): a contract move into this state, for its track, that neither
   * dispatches (the dispatch move starts its own run) nor sends the item back (`returnMove`).
   */
  async function forwardMove(node: Node): Promise<Transition | null> {
    const last = (await store.listTransitions(node.id))
      .filter((t) => t.mode === "applied")
      .at(-1);
    if (!last || last.toState !== node.state) return null;
    const isForward = contracts.transitions.some(
      (m) =>
        !m.escalation &&
        m.from === last.fromState &&
        m.to === last.toState &&
        trackMatches(m, node) &&
        !m.guards.includes(DISPATCH_GUARD) &&
        !m.guards.some((g) => RETURN_GUARDS.includes(g)),
    );
    return isForward ? last : null;
  }

  /** The Council's decision or Didi's answer a move out of an escalation names (escalations.ts). */
  async function escalationAnswer(back: Transition): Promise<ReturnReason | null> {
    const ref = back.triggerRef ?? "";
    const by = ref.startsWith(COUNCIL_TRIGGER)
      ? "council"
      : ref.startsWith(DIDI_TRIGGER)
        ? "didi"
        : null;
    if (!by) return null;
    const decision = await store.getDecision(ref.slice(ref.indexOf(":") + 1));
    return { kind: "escalation_resolved", by, note: decision?.textVerbatim ?? null };
  }

  /** The `failure_count` row of a refused done report by this run, if one was counted. */
  async function refusedReport(
    node: Node,
    runId: string,
  ): Promise<Evidence | undefined> {
    const key = failureCountKey("report_refused", runId);
    return (await store.listEvidence({ nodeId: node.id, kind: "failure_count" })).find(
      (e) => e.runId === runId && e.ref === key,
    );
  }

  /**
   * The `failure_count` row of a capture refusal the Designer caused, counted for this run's
   * report on its head (O-89), if one was counted.
   */
  async function refusedCapture(
    node: Node,
    runId: string,
  ): Promise<Evidence | undefined> {
    return (await store.listEvidence({ nodeId: node.id, kind: "failure_count" })).find(
      (e) =>
        e.runId === runId &&
        e.commitSha !== null &&
        e.ref === captureRefusalKey(node.id, e.commitSha, runId) &&
        field(e.payload, "cause") === "capture_refused",
    );
  }

  /**
   * Whether a cancel covers the item (D-308, ./cancel.ts): Didi's cancel or the Council's stop
   * stands on it or on its idea, or a Council stop on either still waits for Didi's word (its
   * request not opened yet, or open). A stop Didi kept (Reject or Request changes) covers nothing.
   */
  async function cancelCovers(node: Node): Promise<boolean> {
    const idea = await ideaOf(store, node);
    for (const on of idea && idea.id !== node.id ? [node, idea] : [node]) {
      const cancel = await readCancelOn(store, on, idea);
      if (cancel?.status === "cancel") return true;
      if (cancel?.status === "ask_didi") {
        const asked = await askedDidiAbout(store, on, cancel.stop);
        if (!asked || asked.status === "open") return true;
      }
    }
    return false;
  }

  /** Whether a run's failure was counted (`runFailed`, ./failures.ts): its row exists. */
  async function counted(nodeId: string, runId: string): Promise<boolean> {
    const key = failureCountKey("run_failed", runId);
    return (await store.listEvidence({ nodeId, kind: "failure_count" })).some(
      (e) => e.ref === key,
    );
  }

  /** Whether the guards would let the item escalate now (`escalation_trigger_met`). */
  async function escalationDue(node: Node): Promise<boolean> {
    if (!escalationMove) return false;
    const check = await library.checkTransition({
      nodeId: node.id,
      toState: escalationMove.to,
      blockedReason: "check only",
      trigger: { kind: "reconcile", ref: null },
      actor: ACTOR,
    });
    return check.outcome === "allowed";
  }

  async function check(nodeId: string): Promise<BuilderRunCheck> {
    const node = await store.getNode(nodeId);
    if (!node) return { due: false, nodeId, reason: "no_node" };
    return checkNode(node);
  }

  /**
   * `check` on a node the caller has just read, so a pass over every node reads each one once
   * (D-530): most nodes, a Done one among them, are in no building state and need no read at all.
   */
  async function checkNode(node: Node): Promise<BuilderRunCheck> {
    const nodeId = node.id;
    const role = buildingRole(node);
    if (!role) return { due: false, nodeId, reason: "not_building" };
    if (!library.canDispatch(node)) {
      return { due: false, nodeId, reason: "not_dispatchable" };
    }
    const runs = await store.listRuns({ nodeId });
    if (runs.some((r) => r.endedAt === null)) {
      return { due: false, nodeId, reason: "active_run" };
    }
    // A builder run counts once its start was recorded with its `dispatch_record` (O-17). A run
    // that never started (its task or start failed, or its start record was refused) does not,
    // so the next trigger tries again.
    const recorded = new Set(
      (await store.listEvidence({ nodeId, kind: "dispatch_record" })).map(
        (e) => e.runId,
      ),
    );
    const started = runs.filter(
      (r) => !PUSHING_ROLES.includes(r.bot as AgentRole) || recorded.has(r.id),
    );
    let cause: BuilderRunCause | null = null;
    let after: string | null = null;
    const startedSince = (move: Transition): boolean =>
      started.some((r) => r.bot === role && r.startedAt.getTime() >= move.at.getTime());
    const back = await returnMove(node);
    const forward = back ? null : await forwardMove(node);
    if (back && !startedSince(back)) {
      cause = "returned";
    } else if (forward && !startedSince(forward)) {
      cause = "next_step";
    } else {
      const latest = started.at(-1);
      if (latest?.bot === role && latest.outcome === "usage_exhausted")
        cause = "resumed";
      else if (
        latest?.bot === role &&
        ((await refusedReport(node, latest.id)) ||
          (await refusedCapture(node, latest.id)))
      )
        cause = "refused";
      else if (
        latest?.bot === role &&
        (FAILED_RUN_OUTCOMES.includes(latest.outcome) || latest.outcome === "cancelled")
      ) {
        cause = latest.outcome === "cancelled" ? "cancelled" : "failed";
        after = latest.id;
      }
    }
    if (!cause) return { due: false, nodeId, reason: "not_due" };
    // D-413: a run that failed or was cancelled starts again only on work nobody cancelled.
    if (after && (await cancelCovers(node))) {
      return { due: false, nodeId, reason: "cancel_stands" };
    }
    // D-518: a failed run not yet counted is due for its count, which asks for the escalation.
    // An over-budget run makes the escalation due before anything asked for it.
    const toCount =
      cause === "failed" && after !== null && !(await counted(nodeId, after));
    if (!toCount && (await escalationDue(node))) {
      return { due: false, nodeId, reason: "escalation_due" };
    }
    return { due: true, nodeId, role, cause, ...(after ? { runId: after } : {}) };
  }

  /**
   * Didi's words when the move back was the changes-requested move: Didi's latest active answer
   * on the item's visual-approval request asking for changes or rejecting, recorded before the
   * move. Null when the move was another one.
   */
  async function changesRequested(
    node: Node,
    back: Transition,
  ): Promise<ReturnReason | null> {
    const isChangesMove = contracts.transitions.some(
      (m) =>
        !m.escalation &&
        m.from === back.fromState &&
        m.to === back.toState &&
        trackMatches(m, node) &&
        m.guards.includes(CHANGES_REQUESTED_GUARD),
    );
    if (!isChangesMove) return null;
    const topic = visualApprovalTopic(node.id);
    const answer = (await store.listDecisionsForNode(node.id))
      .filter((d) => {
        const outcome = field(d.scope, "outcome");
        return (
          d.status === "active" &&
          d.kind === "answer" &&
          d.byActor === "didi" &&
          field(d.scope, "topicKey") === topic &&
          (outcome === "changes_requested" || outcome === "rejected") &&
          d.recordedAt.getTime() <= back.at.getTime()
        );
      })
      .at(-1);
    if (!answer) return { kind: "not_recorded" };
    // The options the answer named (D-254); two or more ask for one combined option.
    const named = field(answer.scope, "options");
    return {
      kind: "changes_requested",
      outcome:
        field(answer.scope, "outcome") === "rejected"
          ? "rejected"
          : "changes_requested",
      words: answer.textVerbatim,
      options: Array.isArray(named)
        ? named.filter((o): o is string => typeof o === "string")
        : [],
    };
  }

  /**
   * D-259: QA's fail move carried only the head `ci_run` when the PR still carried option folders
   * (none may remain since ADR 0120). The folders are read again from that `ci_run`'s changed
   * paths, so they are the ones the merge refused. Paths only.
   */
  async function leftOptions(node: Node, carried: Set<string>): Promise<ReturnReason> {
    const ciRun = (await store.listEvidence({ nodeId: node.id, kind: "ci_run" }))
      .filter((e) => carried.has(e.id))
      .at(-1);
    if (!ciRun) return { kind: "not_recorded" };
    const found = optionFoldersIn(ciRun);
    if ("problem" in found || found.folders.length === 0) {
      return { kind: "not_recorded" };
    }
    return {
      kind: "option_folders_left",
      refused: "merge",
      commitSha: ciRun.commitSha,
      folders: found.folders,
      earlier: null,
    };
  }

  /**
   * When `option_folders_removed` refused a done report in Finishing design (D-550, O-184): the
   * option folders on that report's head, read again from the head's latest `ci_run`, as the fix
   * round's reason around the refusal, or null when none are recorded there. Paths only.
   */
  async function folderRefusal(
    node: Node,
    reported: Extract<ReturnReason, { kind: "report_refused" }>,
    earlier: ReturnReason,
  ): Promise<ReturnReason | null> {
    const head = reported.commitSha;
    if (!reported.failedGuards.includes(OPTION_FOLDERS_GUARD) || head === null) {
      return null;
    }
    const ciRun = (
      await store.listEvidence({ nodeId: node.id, kind: "ci_run", commitSha: head })
    ).at(-1);
    if (!ciRun) return null;
    const found = optionFoldersIn(ciRun);
    if ("problem" in found || found.folders.length === 0) return null;
    return {
      kind: "option_folders_left",
      refused: "report",
      commitSha: head,
      folders: found.folders,
      earlier,
    };
  }

  /**
   * The screen lock's record (ADR 0120 section 6.6, D-550) as the fix round's reason, or null when
   * the row is not the runner's lock or does not say `differs`. Each changed screen and render,
   * the lock's fixed finding found by matching the table (never the row's text), and the changed
   * area when the lock measured one: whole numbers only.
   */
  function screensChanged(
    row: Evidence,
    earlier: ReturnReason | null,
  ): ReturnReason | null {
    if (
      row.recordedBy !== "runner" ||
      row.commitSha === null ||
      row.ref !== screenLockRef(row.commitSha) ||
      field(row.payload, "method") !== PIXEL_EXACT
    ) {
      return null;
    }
    const lock = readVisualComparison(row.payload);
    if (!lock || lock.outcome !== "differs") return null;
    const raw = field(row.payload, "components");
    const entries = Array.isArray(raw) ? raw : [];
    const known = Object.values(LOCK_FINDING_TEXT);
    return {
      kind: "screens_changed",
      commitSha: row.commitSha,
      screens: lock.components.flatMap((c, i) => {
        if (c.result === "match") return [];
        const what = c.findings[0]?.what;
        return [
          {
            screen: c.component,
            render: c.variant,
            finding: known.find((t) => t === what) ?? null,
            changedArea: areaOf(field(entries[i], "changedArea")),
          },
        ];
      }),
      earlier,
    };
  }

  /**
   * When the screen lock's guard refused a done report: the lock's record on that report's head,
   * as the fix round's reason around the refusal, or null when none says `differs`.
   */
  async function lockRefusal(
    node: Node,
    reported: Extract<ReturnReason, { kind: "report_refused" }>,
  ): Promise<ReturnReason | null> {
    if (!reported.failedGuards.includes(LOCK_GUARD) || reported.commitSha === null) {
      return null;
    }
    const head = reported.commitSha;
    const row = (
      await store.listEvidence({
        nodeId: node.id,
        kind: "visual_comparison",
        commitSha: head,
      })
    )
      .filter((e) => e.recordedBy === "runner" && e.ref === screenLockRef(head))
      .at(-1);
    return row ? screensChanged(row, reported) : null;
  }

  /** The evidence the fail move carried, of the kinds that say why. */
  async function reasonFrom(node: Node, back: Transition): Promise<ReturnReason> {
    const answered = await escalationAnswer(back);
    if (answered) return answered;
    const changes = await changesRequested(node, back);
    if (changes) return changes;
    const carried = new Set(back.evidenceIds);
    const rows: Evidence[] = [];
    for (const kind of [
      "qa_verdict",
      "visual_comparison",
      "staging_check",
      "staging_deploy_failed",
    ] as const) {
      rows.push(
        ...(await store.listEvidence({ nodeId: node.id, kind })).filter((e) =>
          carried.has(e.id),
        ),
      );
    }
    const evidence = rows
      .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime())
      .at(-1);
    if (!evidence) return leftOptions(node, carried);
    if (evidence.kind === "qa_verdict") {
      const verdict = readQaVerdict(evidence.payload);
      if (!verdict || verdict.verdict !== "fail") return { kind: "not_recorded" };
      return {
        kind: "qa_fail",
        commitSha: evidence.commitSha,
        findings: verdict.findings,
      };
    }
    if (evidence.kind === "visual_comparison") {
      // D-252, ADR 0120: the screen lock found approved screens that changed on the head.
      const locked = screensChanged(evidence, null);
      if (locked) return locked;
      // D-252: QA's visual run found the components differ from the approved option. None has
      // run since D-550, so only its old rows reach this.
      const visual = readVisualComparison(evidence.payload);
      if (!visual || visual.outcome !== "differs") return { kind: "not_recorded" };
      return {
        kind: "visual_differs",
        commitSha: evidence.commitSha,
        option: visual.option,
        components: visual.components
          .filter((c) => c.result !== "match")
          .map((c) => ({
            component: c.component,
            variant: c.variant,
            result: c.result,
            findings: c.findings,
          })),
      };
    }
    if (evidence.kind === "staging_check") {
      return {
        kind: "staging_check_failed",
        mergeCommitSha: evidence.commitSha,
        servedCommitSha: text(field(evidence.payload, "servedCommitSha")),
      };
    }
    return {
      kind: "staging_deploy_failed",
      mergeCommitSha: evidence.commitSha,
      deployedSha: text(field(evidence.payload, "deployedSha")),
      refusal: readDeployRefusal(evidence.payload)?.text ?? null,
    };
  }

  return {
    /** Whether a builder run is due on the node now, and for which role. Reads only. */
    check,
    checkNode,

    /** Every node a builder run is due on now, in the store's node order. Reads only. */
    async listDue(): Promise<Extract<BuilderRunCheck, { due: true }>[]> {
      const due: Extract<BuilderRunCheck, { due: true }>[] = [];
      for (const node of await store.listNodes({})) {
        const result = await checkNode(node);
        if (result.due) due.push(result);
      }
      return due;
    },

    /**
     * Why the item came back, for the builder's input: from the evidence the fail move that sent
     * it into its current state carried. When the role's latest run reported done and the report
     * was refused (O-43), that comes first, with the checks that failed, and the fail move's reason
     * after it. When option capture refused that run's options for a reason the Designer caused
     * (O-89), the refusal's fixed text comes before both. Null when none is how it got here (a
     * first run).
     */
    async returnReason(nodeId: string): Promise<ReturnReason | null> {
      const node = await store.getNode(nodeId);
      const role = node ? buildingRole(node) : null;
      if (!node || !role) return null;
      const back = await returnMove(node);
      const earlier = back ? await reasonFrom(node, back) : null;
      const latest = (await store.listRuns({ nodeId }))
        .filter((r) => r.bot === role)
        .at(-1);
      const refused = latest ? await refusedReport(node, latest.id) : undefined;
      const guards = refused ? field(refused.payload, "failedGuards") : undefined;
      const reported: ReturnReason | null = refused
        ? {
            kind: "report_refused",
            failedGuards: Array.isArray(guards)
              ? guards.filter((g): g is string => typeof g === "string")
              : [],
            commitSha: refused.commitSha,
            earlier,
          }
        : earlier;
      // ADR 0120 section 6.6: a report the screen lock refused names the changed screens, and
      // one `option_folders_removed` refused names the folders left (O-184), the lock's around it.
      const locked =
        reported?.kind === "report_refused" && refused
          ? await lockRefusal(node, reported)
          : null;
      const folders =
        reported?.kind === "report_refused" && refused
          ? await folderRefusal(node, reported, locked ?? reported)
          : null;
      const why = folders ?? locked ?? reported;
      const capture = latest ? await refusedCapture(node, latest.id) : undefined;
      if (!capture) return why;
      // The text comes from the runner's own table by the refusal's code, never from the row.
      const refusal = DESIGNER_REFUSALS.find(
        (r) => r === field(capture.payload, "refusal"),
      );
      if (!refusal) return why ?? { kind: "not_recorded" };
      return {
        kind: "capture_refused",
        refusal,
        text: CAPTURE_REFUSAL_TEXT[refusal],
        commitSha: capture.commitSha,
        earlier: why,
      };
    },
  };
}

export type BuilderRuns = ReturnType<typeof createBuilderRuns>;

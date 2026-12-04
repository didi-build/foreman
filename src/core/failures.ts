// The P-03 failure counts that have no move of their own (build plan M3.5, D-169, O-43, O-44,
// O-89, D-413, O-142). QA's fail and the staging fail count in the transaction of their move back
// (src/core/run-reports.ts, src/core/staging.ts). Four counts have no move: a done report the
// runner refused on its guards, a repeated failed start, an option capture refused for a
// reason the Designer caused (src/core/option-capture.ts), and a builder or QA run that started
// and ended `fail`, `timeout` or `budget_exceeded`, counted before the runner starts it again
// (D-413, flows/lib/builder-runs.ts; for QA, D-516, flows/lib/ready-runs.ts and
// flows/lib/reconcile-steps.ts; over budget, D-518). Each is recorded as `failure_count`
// evidence on the node under a key that names its cause and run (for a capture refusal, its node
// head and run, so a pass asking again counts once and each empty fix round once more, D-293), in the transaction that adds one to `failure`, so the
// row and the count commit together and a repeated report or a retried flow counts once. After a count the
// runner asks for the escalation with the same trigger, which `escalation_trigger_met` allows once
// `failure` reaches `failure_threshold`; asking again after a count is how a call cut short
// between the two is recovered.
//
// Which reports and which starts count is decided by the callers' rules below and in
// run-reports.ts, never by an agent's word. Dry run and the kill switch count nothing: the switches
// are read inside the transaction that writes. Plain logic over an injected store, contracts,
// guards, clock and id source (D-162).
import { createEscalations, type EscalationMove } from "./escalations.ts";
import type { Contracts, GuardRegistry } from "./contracts.ts";
import type { Clock, IdSource, Trigger } from "./library.ts";
import type { AgentRole, Evidence, Json, Run, Store, StoreOps } from "./store.ts";
import { PUSHING_ROLES } from "./task-input.ts";
import { isCloseTaskType } from "./task-types.ts";

/**
 * A run admitted and ended `fail` by the runner before it started: it has no handle. Such a run
 * never reached an agent, so a caller that asks whether a role already ran on an item leaves it
 * out (QA's run in review, src/core/ready-runs.ts).
 */
export async function failedStart(
  store: Pick<StoreOps, "getRunHandle">,
  run: Run,
): Promise<boolean> {
  return run.outcome === "fail" && (await store.getRunHandle(run.id)) === null;
}

/** Why a `failure_count` row added one to `failure`. */
export type FailureCause =
  | "report_refused"
  | "dispatch_failed"
  | "capture_refused"
  /**
   * A builder or QA run that started and ended `fail`, `timeout` or `budget_exceeded` (D-413,
   * O-142, D-516, D-518).
   */
  | "run_failed";

/**
 * The run ends of a builder or QA run that count as a failure and start another run (D-413,
 * D-516). An end over the run's turn or dollar limit is one (D-518): its count asks for the
 * escalation, which `escalation_trigger_met` allows at once for a run over budget in the current
 * state, so the item goes to the Council and the next run starts once it comes back.
 */
export const FAILED_RUN_OUTCOMES: readonly (string | null)[] = [
  "fail",
  "timeout",
  "budget_exceeded",
];

/** The escalation's reason for a counted run (D-413, D-516, D-518): a fixed sentence. */
export function runFailedReason(qa: boolean, outcome: string | null): string {
  const who = qa ? "a QA run" : "a builder run";
  return outcome === "budget_exceeded"
    ? `${who} went over its turn or dollar limit`
    : `${who} failed or timed out, and the failure counter reached its limit`;
}

/** The key a count is recorded under: one per cause and run. */
export const failureCountKey = (
  cause: Exclude<FailureCause, "capture_refused">,
  runId: string,
): string => `runner:failure_count:${cause}:run-${runId}`;

/**
 * The key a capture refusal is counted under: one per item, head and Designer run (O-89, D-293),
 * so a pass asking again counts nothing more, but each fix round that ends on the same refused
 * head counts once.
 */
export const captureRefusalKey = (
  nodeId: string,
  headSha: string,
  runId: string,
): string => `runner:failure_count:capture_refused:${nodeId}:${headSha}:run-${runId}`;

/**
 * How many failed starts in a row on an item make a dispatch failure "repeated" (P-03, O-44): the
 * first is retried by the next trigger without a count, and each one after it in the same row
 * counts one.
 */
export const DISPATCH_FAILURES_BEFORE_COUNT = 1;

export interface FailuresOptions {
  store: Store;
  contracts: Contracts;
  guards: GuardRegistry;
  clock: Clock;
  ids: IdSource;
}

/** What a count did. `already_counted` and `counted` both ask for the escalation. */
export type FailureCount =
  | {
      counted: true | "already_counted";
      failures: number;
      escalation?: EscalationMove;
    }
  | {
      counted: false;
      reason:
        | "kill_switch"
        | "dry_run"
        | "no_run"
        | "no_node"
        | "not_a_failed_start"
        | "first_failed_start"
        /** A Council run's failed start counts as one of its question's runs instead (D-228). */
        | "council_run"
        /**
         * Not a Developer, Designer or QA run on its item's work (D-413, D-516): a close run, or a
         * Council or Triage run, say.
         */
        | "not_a_builder_run"
        /** The run did not end `fail` or `timeout`: a cancelled run never counts (D-413). */
        | "not_a_failed_run"
        /**
         * The run never started (a builder's has no `dispatch_record`, a QA run no handle), which
         * `dispatchFailed` counts (D-413).
         */
        | "not_started";
    };

export function createFailures(options: FailuresOptions) {
  const { store, clock, ids } = options;
  const escalations = createEscalations(options);

  /** One count under its key, with its evidence row, in one transaction. */
  async function countOnce(
    run: Run & { nodeId: string },
    cause: FailureCause,
    payload: { [key: string]: Json },
    commitSha: string | null,
    key: string,
  ): Promise<
    { counted: true | "already_counted"; failures: number } | "kill_switch" | "dry_run"
  > {
    return store.transaction(async (tx) => {
      if ((await tx.getSetting("kill_switch"))?.value === true) return "kill_switch";
      if ((await tx.getSetting("dry_run"))?.value !== false) return "dry_run";
      const at = clock.now();
      const evidence: Evidence = {
        id: ids.next(),
        nodeId: run.nodeId,
        runId: run.id,
        kind: "failure_count",
        ref: key,
        commitSha,
        payload: { cause, ...payload },
        recordedBy: "runner",
        recordedAt: at,
        supersedesId: null,
      };
      const current = await tx.getCounter(run.nodeId, "failure");
      if (!(await tx.insertEvidenceOnce(evidence, key))) {
        return { counted: "already_counted" as const, failures: current };
      }
      await tx.setCounter(run.nodeId, "failure", current + 1, at);
      return { counted: true as const, failures: current + 1 };
    });
  }

  /** Counts, then asks for the escalation with the trigger the count came from. */
  async function countAndEscalate(
    run: Run & { nodeId: string },
    cause: FailureCause,
    payload: { [key: string]: Json },
    commitSha: string | null,
    trigger: Trigger,
    reason: string,
    key: string,
  ): Promise<FailureCount> {
    const counted = await countOnce(run, cause, payload, commitSha, key);
    if (counted === "kill_switch" || counted === "dry_run") {
      return { counted: false, reason: counted };
    }
    const escalation = await escalations.escalate(run.nodeId, trigger, reason);
    return {
      ...counted,
      ...(escalation && escalation.outcome !== "rejected" ? { escalation } : {}),
    };
  }

  const withNode = (run: Run | null): (Run & { nodeId: string }) | null =>
    run && run.nodeId ? (run as Run & { nodeId: string }) : null;

  return {
    /**
     * A done report the runner refused on the guards of its move (P-03): `failure` up by one,
     * once per report. The caller (src/core/run-reports.ts) decides that the report counts.
     */
    async reportRefused(
      runId: string,
      trigger: Trigger,
      failedGuards: string[],
      headSha: string | null,
    ): Promise<FailureCount> {
      const run = withNode(await store.getRun(runId));
      if (!run) return { counted: false, reason: "no_run" };
      return countAndEscalate(
        run,
        "report_refused",
        { failedGuards },
        headSha,
        trigger,
        "a done report was refused on its guards, and the failure counter reached its limit",
        failureCountKey("report_refused", run.id),
      );
    },

    /**
     * A repeated dispatch failure (P-03, O-44): a run the runner admitted and then ended `fail`
     * because its task or its start failed (it has no handle), when it is not the first such run
     * in a row on the item. The row is the node's latest runs that all ended this way; a run that
     * started, or a refusal that admitted no run (the kill switch, dry run, the limits, the
     * usage-exhausted wait), is not part of it and does not count. A Council run is not the
     * item's work: its failed start counts as one of its question's runs (src/core/council.ts).
     */
    async dispatchFailed(runId: string): Promise<FailureCount> {
      const run = withNode(await store.getRun(runId));
      if (!run) return { counted: false, reason: "no_run" };
      if (!(await store.getNode(run.nodeId)))
        return { counted: false, reason: "no_node" };
      if (run.bot === "council") return { counted: false, reason: "council_run" };
      if (!(await failedStart(store, run))) {
        return { counted: false, reason: "not_a_failed_start" };
      }
      // The item's own work only: a Council run on the item is not part of the row.
      const runs = (await store.listRuns({ nodeId: run.nodeId })).filter(
        (r) => r.bot !== "council",
      );
      const upTo = runs.slice(0, runs.findIndex((r) => r.id === run.id) + 1);
      let inRow = 0;
      for (let i = upTo.length - 1; i >= 0; i--) {
        if (!(await failedStart(store, upTo[i] as Run))) break;
        inRow++;
      }
      if (inRow <= DISPATCH_FAILURES_BEFORE_COUNT) {
        return { counted: false, reason: "first_failed_start" };
      }
      return countAndEscalate(
        run,
        "dispatch_failed",
        { failedStartsInRow: inRow },
        null,
        { kind: "event", ref: `dispatch_failed:${run.id}` },
        "the dispatch failed repeatedly, and the failure counter reached its limit",
        failureCountKey("dispatch_failed", run.id),
      );
    },

    /**
     * An option capture the runner refused for a reason the Designer caused (O-89): `failure` up
     * by one, once per item, head and Designer run (D-293), so the reconcile pass asking again
     * counts nothing more, while a fix round that ends without a new head counts once more and
     * repeated empty rounds escalate. The row names the Designer run whose
     * report the capture was for, so the fix round goes on from it (src/core/builder-runs.ts), and
     * the refusal by its code only. The caller (src/core/option-capture.ts) decides the refusal
     * is the Designer's. The escalation's trigger names the head.
     */
    async captureRefused(
      runId: string,
      headSha: string,
      refusal: string,
      failedGuards: string[],
    ): Promise<FailureCount> {
      const run = withNode(await store.getRun(runId));
      if (!run) return { counted: false, reason: "no_run" };
      return countAndEscalate(
        run,
        "capture_refused",
        { refusal, failedGuards },
        headSha,
        { kind: "event", ref: `capture_refused:${headSha}:run-${run.id}` },
        "the runner refused to capture the Designer's options, and the failure counter reached its limit",
        captureRefusalKey(run.nodeId, headSha, run.id),
      );
    },

    /**
     * A builder or QA run that started and ended `fail` (its result included, `bad_output` or a
     * QA verdict the image refused, say), `timeout` or `budget_exceeded` (D-413, O-142, D-516,
     * D-518): `failure` up by one, once per run, then the escalation with the trigger
     * `run_failed:<run id>`, which the guards allow at `failure_threshold`, so the third failure
     * escalates as other repeated failures do, and at once for a run over budget in the current
     * state (`escalation_trigger_met`). A run with no `dispatch_record` never
     * started: its task, its start or its start record failed, which `dispatchFailed` and the
     * start path handle as before. A `cancelled` run never counts: the runner stopped it (the kill
     * switch, D-202). The caller (flows/lib/builder-runs.ts; for QA, flows/lib/ready-runs.ts and
     * flows/lib/reconcile-steps.ts) counts it before the run that follows it starts, so a run-end
     * flow cut short is counted by the next trigger. A QA run has no `dispatch_record`: it started
     * when the runtime gave it a handle.
     */
    async runFailed(runId: string): Promise<FailureCount> {
      const run = withNode(await store.getRun(runId));
      if (!run) return { counted: false, reason: "no_run" };
      const qa = run.bot === "qa";
      if (
        !qa &&
        (!PUSHING_ROLES.includes(run.bot as AgentRole) || isCloseTaskType(run.taskType))
      ) {
        return { counted: false, reason: "not_a_builder_run" };
      }
      if (run.endedAt === null || !FAILED_RUN_OUTCOMES.includes(run.outcome)) {
        return { counted: false, reason: "not_a_failed_run" };
      }
      const started = qa
        ? (await store.getRunHandle(run.id)) !== null
        : (
            await store.listEvidence({ nodeId: run.nodeId, kind: "dispatch_record" })
          ).some((e) => e.runId === run.id);
      if (!started) return { counted: false, reason: "not_started" };
      return countAndEscalate(
        run,
        "run_failed",
        { outcome: run.outcome },
        null,
        { kind: "event", ref: `run_failed:${run.id}` },
        runFailedReason(qa, run.outcome),
        failureCountKey("run_failed", run.id),
      );
    },
  };
}

export type Failures = ReturnType<typeof createFailures>;

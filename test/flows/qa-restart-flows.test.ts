// Seam: the run-end and reconcile flows with a fake agent runtime, on the memory store with the
// real machine-2 contracts and guards: a QA run that started and then failed or timed out (a
// verdict the QA image refused, say) is not QA having reviewed the head. Its failure counts once
// toward `failure`, then QA runs again on the same head; the third failure escalates the item and
// starts nothing (D-516, as D-413 does for builder runs). A QA run over its turn or dollar limit
// counts the same way, and the escalation rule's own over-budget trigger sends the item to the
// Council at once (D-518). The check and the count are unit-tested in test/reconcile-live.test.ts
// and test/escalations.test.ts.
import { describe, expect, it } from "vitest";

import { run as dispatch } from "../../flows/dispatch.ts";
import { run as reconcileFlow } from "../../flows/reconcile.ts";
import { run as recordRunEnd } from "../../flows/record-run-end.ts";
import type { AgentRunResult } from "../../src/adapters/agent-runtime/runtime.ts";
import { failureCountKey } from "../../src/core/failures.ts";
import { createLibrary } from "../../src/core/library.ts";
import { HEAD } from "../reconcile-fixture.ts";
import { createFlowFixture, type FlowFixture } from "./flow-fixture.ts";

const RESULT: AgentRunResult = {
  outcome: "success",
  detail: "done",
  finalText: "never stored",
  turns: 12,
  costUsd: 0.4,
  minutes: 6,
  tokens: { uncachedInput: 100, cachedInput: 900, output: 50 },
  model: "claude-sonnet-5-5",
};

/** QA's end as the runtime reports a verdict the image refused (warm-up run 3, 2026-12-02). */
const REFUSED_VERDICT: AgentRunResult = {
  ...RESULT,
  outcome: "fail",
  detail: "job_failed",
  failure: { error: "the verdict is unusable" },
};

/** Makes the clock move one second at each read, as a real clock moves between steps. */
function ticking(t: FlowFixture) {
  const read = t.clock.now;
  t.clock.now = () => {
    t.advanceMinutes(1 / 60);
    return read();
  };
}

/** A code item whose Developer reported done on HEAD (PR 7), and QA's review run started on it. */
async function inReview() {
  const f = await createFlowFixture();
  ticking(f);
  await f.live();
  const node = await f.node("ready_for_dev");
  const started = await dispatch(f.deps, { nodeId: node.id, role: "developer" });
  if (started.outcome !== "started") throw new Error("the Developer was not started");
  await f.evidence(
    node.id,
    "ci_run",
    { conclusion: "success", pr: 7, changedPaths: ["src/a.ts"] },
    { commitSha: HEAD },
  );
  await f.evidence(node.id, "docs_note", { impact: "none" }, { commitSha: HEAD });
  f.runtime.status.set(started.runId, { state: "finished", result: RESULT });
  const reported = await recordRunEnd(f.deps, { runId: started.runId });
  const qa = "qaRuns" in reported ? reported.qaRuns?.[0]?.result : undefined;
  if (qa?.outcome !== "started") throw new Error("QA was not started");
  return { f, node, qaRun: qa.runId };
}

/** QA's run ends as `result`, and its end is recorded. */
async function qaEnds(f: FlowFixture, runId: string, result: AgentRunResult) {
  f.runtime.status.set(runId, { state: "finished", result });
  return recordRunEnd(f.deps, { runId });
}

describe("a QA run that started and failed starts QA again (flow: fake adapters, D-516)", () => {
  it("counts the failed run once, then starts QA's review again on the same pull request and head", async () => {
    const { f, node, qaRun } = await inReview();
    const ended = await qaEnds(f, qaRun, REFUSED_VERDICT);
    expect(ended).toMatchObject({
      outcome: "recorded",
      failure: {
        outcome: "fail",
        detail: "job_failed",
        error: "the verdict is unusable",
      },
      qaRuns: [
        {
          nodeId: node.id,
          prNumber: 7,
          headSha: HEAD,
          taskType: null,
          failureCounts: [{ counted: true, failures: 1 }],
          result: { outcome: "started" },
        },
      ],
    });
    const rows = (await f.store.listEvidence({ nodeId: node.id })).filter(
      (e) => e.kind === "failure_count",
    );
    expect(rows).toMatchObject([
      { runId: qaRun, ref: failureCountKey("run_failed", qaRun) },
    ]);
    const qaRuns = (await f.store.listRuns({ nodeId: node.id })).filter(
      (r) => r.bot === "qa",
    );
    expect(qaRuns.map((r) => [r.headSha, r.prNumber])).toEqual([
      [HEAD, 7],
      [HEAD, 7],
    ]);
    expect((await f.store.getNode(node.id))?.state).toBe("in_qa_review");
    // A repeated trigger for the same end counts nothing more and starts nothing more.
    expect(await recordRunEnd(f.deps, { runId: qaRun })).toMatchObject({
      outcome: "already_recorded",
    });
    expect(await f.store.listRuns({ nodeId: node.id })).toHaveLength(3);
  });

  it("escalates at the third failed or timed-out QA run and starts nothing", async () => {
    const { f, node, qaRun } = await inReview();
    const second = await qaEnds(f, qaRun, REFUSED_VERDICT);
    const secondRun =
      "qaRuns" in second && second.qaRuns?.[0]?.result.outcome === "started"
        ? second.qaRuns[0].result.runId
        : "";
    const third = await qaEnds(f, secondRun, {
      ...RESULT,
      outcome: "timeout",
      detail: "deadline_exceeded",
    });
    const thirdRun =
      "qaRuns" in third && third.qaRuns?.[0]?.result.outcome === "started"
        ? third.qaRuns[0].result.runId
        : "";
    expect(thirdRun).not.toBe("");
    const last = await qaEnds(f, thirdRun, REFUSED_VERDICT);
    expect(last).toMatchObject({
      qaRuns: [
        {
          failureCounts: [
            { counted: "already_counted", failures: 2 },
            { counted: "already_counted", failures: 2 },
            {
              counted: true,
              failures: 3,
              escalation: { outcome: "applied", toState: "escalated_to_council" },
            },
          ],
          result: { outcome: "not_started", reason: "not_review" },
        },
      ],
    });
    expect((await f.store.getNode(node.id))?.state).toBe("escalated_to_council");
    expect(
      (await f.store.listRuns({ nodeId: node.id })).filter((r) => r.bot === "qa"),
    ).toHaveLength(3);
  });

  it("the reconcile pass counts a failed QA run no run-end started QA after, and starts QA once", async () => {
    const { f, node, qaRun } = await inReview();
    // The run's end recorded with nothing after it, as when the run-end flow was cut short.
    await f.store.endRun(qaRun, {
      endedAt: f.clock.now(),
      outcome: "fail",
      turns: 20,
      minutes: 3,
      costUsd: 0.06,
      tokens: null,
      transcriptRef: null,
      usageExhaustedCause: null,
      retryAfterSeconds: null,
      serviceTierServed: null,
      capacityRetries: null,
      capacityWaitSeconds: null,
      firstTokenMs: null,
      reportedCostUsd: null,
    });
    const pass = await reconcileFlow(f.deps);
    expect(pass.dispatched).toMatchObject([
      { nodeId: node.id, role: "qa", plan: "planned", result: { outcome: "started" } },
    ]);
    expect(
      (await f.store.listEvidence({ nodeId: node.id })).filter(
        (e) => e.kind === "failure_count",
      ),
    ).toMatchObject([{ runId: qaRun, ref: failureCountKey("run_failed", qaRun) }]);
    // The new run is active: the next pass starts nothing.
    expect((await reconcileFlow(f.deps)).dispatched).toEqual([]);
    expect(
      (await f.store.listRuns({ nodeId: node.id })).filter((r) => r.bot === "qa"),
    ).toHaveLength(2);
  });

  it("starts nothing more after a QA run that ended with its verdict", async () => {
    const { f, node, qaRun } = await inReview();
    await f.evidence(
      node.id,
      "qa_verdict",
      { verdict: "fail", findings: [], evidenceIds: [] },
      { commitSha: HEAD, runId: qaRun },
    );
    const ended = await qaEnds(f, qaRun, {
      ...RESULT,
      structured: { verdict: "fail", findings: [], evidenceIds: [] },
    });
    expect(ended).not.toHaveProperty("qaRuns");
    expect(
      (await f.store.listEvidence({ nodeId: node.id })).filter(
        (e) => e.kind === "failure_count",
      ),
    ).toEqual([]);
  });
});

/** QA's end as the runtime reports a run that reached its turn limit (form-trial, 2026-12-04). */
const OVER_BUDGET: AgentRunResult = {
  ...RESULT,
  outcome: "budget_exceeded",
  detail: "max_turns",
  failure: { error: "the run reached its turn limit" },
};

describe("a QA run over its turn or dollar limit goes to the Council at once (flow: fake adapters, D-518)", () => {
  it("counts the run once and escalates the item with the reason, starting no QA run", async () => {
    const { f, node, qaRun } = await inReview();
    const ended = await qaEnds(f, qaRun, OVER_BUDGET);
    expect(ended).toMatchObject({
      outcome: "recorded",
      failure: { outcome: "budget_exceeded", detail: "max_turns" },
      qaRuns: [
        {
          nodeId: node.id,
          failureCounts: [
            {
              counted: true,
              failures: 1,
              escalation: { outcome: "applied", toState: "escalated_to_council" },
            },
          ],
          result: { outcome: "not_started", reason: "not_review" },
        },
      ],
    });
    expect(await f.store.getNode(node.id)).toMatchObject({
      state: "escalated_to_council",
      blockedReason: "a QA run went over its turn or dollar limit",
    });
    expect(
      (await f.store.listRuns({ nodeId: node.id })).filter((r) => r.bot === "qa"),
    ).toHaveLength(1);
  });

  it("the reconcile pass escalates an over-budget QA run no run-end handled, and starts no QA run", async () => {
    const { f, node, qaRun } = await inReview();
    await f.store.endRun(qaRun, {
      endedAt: f.clock.now(),
      outcome: "budget_exceeded",
      turns: 80,
      minutes: 9,
      costUsd: 0.52,
      tokens: null,
      transcriptRef: null,
      usageExhaustedCause: null,
      retryAfterSeconds: null,
      serviceTierServed: null,
      capacityRetries: null,
      capacityWaitSeconds: null,
      firstTokenMs: null,
      reportedCostUsd: null,
    });
    // The count escalated the item as QA was about to start, so the start stands down.
    expect((await reconcileFlow(f.deps)).dispatched).toMatchObject([
      {
        nodeId: node.id,
        role: "qa",
        plan: "planned",
        result: { outcome: "state_changed" },
      },
    ]);
    expect((await f.store.getNode(node.id))?.state).toBe("escalated_to_council");
    expect(
      (await f.store.listEvidence({ nodeId: node.id })).filter(
        (e) => e.kind === "failure_count",
      ),
    ).toMatchObject([{ runId: qaRun, ref: failureCountKey("run_failed", qaRun) }]);
    expect(
      (await f.store.listRuns({ nodeId: node.id })).filter((r) => r.bot === "qa"),
    ).toHaveLength(1);
  });

  it("once the Council sends the item back, the next pass starts QA's review again on the same head", async () => {
    const { f, node, qaRun } = await inReview();
    await qaEnds(f, qaRun, OVER_BUDGET);
    await createLibrary(f.deps).recordDecision({
      projectId: f.projectId,
      nodeId: node.id,
      kind: "council_decision",
      scope: { changesProductDirection: false, passesGate: false },
      textVerbatim: "Review the change again with fewer page loads.",
      byActor: "council",
    });
    const pass = await reconcileFlow(f.deps);
    expect(pass.escalations).toMatchObject([
      { nodeId: node.id, step: "returned", move: { toState: "in_qa_review" } },
    ]);
    expect(await f.store.getCounter(node.id, "failure")).toBe(0);
    // The pass returns the item after its dispatch step ran, so the next pass starts QA: the
    // run already counted, with the counter reset and no over-budget run in the new state, no
    // longer escalates.
    expect((await reconcileFlow(f.deps)).dispatched).toMatchObject([
      { nodeId: node.id, role: "qa", plan: "planned", result: { outcome: "started" } },
    ]);
    const qaRuns = (await f.store.listRuns({ nodeId: node.id })).filter(
      (r) => r.bot === "qa",
    );
    expect(qaRuns.map((r) => [r.headSha, r.prNumber, r.endedAt === null])).toEqual([
      [HEAD, 7, false],
      [HEAD, 7, true],
    ]);
    expect((await f.store.getNode(node.id))?.state).toBe("in_qa_review");
  });
});

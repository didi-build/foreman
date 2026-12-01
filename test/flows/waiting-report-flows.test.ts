// Seam: a builder's done report asked while CI was still pending on its head, asked again once CI
// has a result (D-506, O-43), through `waitingReportPass` (flows/lib/builder-runs.ts) with fake
// adapters on the memory store and the real machine-2 contracts and guards. Before D-506 nothing
// asked it again: an item whose builder ended before CI did, and whose CI then failed, waited
// with no run.
import { describe, expect, it } from "vitest";

import {
  reportedMoveAndFixRound,
  waitingReportPass,
} from "../../flows/lib/builder-runs.ts";
import { createRunReports } from "../../src/core/run-reports.ts";
import type { AgentRole, Run } from "../../src/core/store.ts";
import { REPO } from "../reconcile-fixture.ts";
import { createFlowFixture, HEAD, type FlowFixture } from "./flow-fixture.ts";

async function end(
  f: FlowFixture,
  run: Run,
  outcome: NonNullable<Run["outcome"]> = "success",
) {
  await f.store.endRun(run.id, {
    endedAt: f.clock.now(),
    outcome,
    turns: 5,
    minutes: 10,
    costUsd: 0.1,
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
}

/** A code item In development whose Developer run ended `success` while CI was pending on HEAD. */
async function endedBeforeCi(outcome: NonNullable<Run["outcome"]> = "success") {
  const f = await createFlowFixture();
  await f.live();
  const node = await f.node("in_development");
  f.advanceMinutes(1);
  const role: AgentRole = "developer";
  const run = await f.run(node.id, role);
  // The run's docs note, as its image's wrapper records it with the pull request.
  await f.evidence(
    node.id,
    "docs_note",
    { impact: "none" },
    { runId: run.id, commitSha: HEAD },
  );
  await f.evidence(
    node.id,
    "dispatch_record",
    { repo: REPO, branch: `foreman/${node.id}` },
    { runId: run.id },
  );
  await f.evidence(
    node.id,
    "ci_run",
    { conclusion: "pending", pr: 7, changedPaths: ["src/a.ts"] },
    { commitSha: HEAD },
  );
  f.advanceMinutes(10);
  await end(f, run, outcome);
  return { f, node, run };
}

/** CI's result on HEAD, as the ingest flow records it. */
const ciEnds = (f: FlowFixture, nodeId: string, conclusion: "success" | "failure") =>
  f.evidence(
    nodeId,
    "ci_run",
    { conclusion, pr: 7, changedPaths: ["src/a.ts"] },
    { commitSha: HEAD },
  );

describe("a done report asked while CI was pending, asked again once CI has a result (flow: fake adapters, D-506)", () => {
  it("counts the refusal on a red head and starts the fix round, once", async () => {
    const { f, node, run } = await endedBeforeCi();
    // The run-end flow asks the report: refused on CI still pending, and not counted.
    expect(await reportedMoveAndFixRound(f.deps, run.id)).toMatchObject({
      move: { requested: true, outcome: "rejected" },
      builderRuns: [],
    });
    expect(
      await f.store.listEvidence({ nodeId: node.id, kind: "failure_count" }),
    ).toEqual([]);
    // Nothing waits on a pending head.
    expect(await createRunReports(f.deps).reportWaitingOnCi(node.id)).toBeNull();

    await ciEnds(f, node.id, "failure");
    expect(await createRunReports(f.deps).reportWaitingOnCi(node.id)).toBe(run.id);
    expect(await waitingReportPass(f.deps, [node.id])).toMatchObject([
      {
        nodeId: node.id,
        runId: run.id,
        after: {
          move: {
            requested: true,
            outcome: "rejected",
            failureCount: { counted: true },
          },
          builderRuns: [{ nodeId: node.id, role: "developer", cause: "refused" }],
        },
      },
    ]);
    expect(
      await f.store.listEvidence({ nodeId: node.id, kind: "failure_count" }),
    ).toHaveLength(1);
    // Counted once: the next pass, or the reconcile flow's, finds nothing waiting.
    expect(await waitingReportPass(f.deps)).toEqual([]);
  });

  it("takes the report's move on a green head", async () => {
    const { f, node, run } = await endedBeforeCi();
    await reportedMoveAndFixRound(f.deps, run.id);
    await ciEnds(f, node.id, "success");
    expect(await waitingReportPass(f.deps)).toMatchObject([
      {
        nodeId: node.id,
        runId: run.id,
        after: {
          move: { requested: true, outcome: "applied", toState: "in_qa_review" },
        },
      },
    ]);
    expect((await f.store.getNode(node.id))?.state).toBe("in_qa_review");
  });

  it("finds nothing for a run that did not end success, or when another role's run is the latest", async () => {
    const failed = await endedBeforeCi("fail");
    await ciEnds(failed.f, failed.node.id, "failure");
    expect(
      await createRunReports(failed.f.deps).reportWaitingOnCi(failed.node.id),
    ).toBeNull();

    const { f, node } = await endedBeforeCi();
    await ciEnds(f, node.id, "failure");
    const qa = await f.run(node.id, "qa");
    await end(f, qa);
    expect(await createRunReports(f.deps).reportWaitingOnCi(node.id)).toBeNull();
  });
});

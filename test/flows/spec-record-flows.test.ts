// Seam: the run-end step after a Designer run (flows/lib/builder-runs.ts) with fake adapters on the
// memory store and the real machine-2 contracts and guards (D-503, D-502). Before ADR 0120 slice
// 5b the runner recorded the spec the run left before its report asked for the move out of
// Writing spec. Since D-550 no state's move needs that record: a Designer run in Finishing design
// records no spec, reads nothing from GitHub for it, and its report asks for the move into In QA
// review as any done report. Slice 6 removes the step. The record's own rules are in
// test/spec-record.test.ts.
import { describe, expect, it } from "vitest";

import { reportedMoveAndFixRound } from "../../flows/lib/builder-runs.ts";
import { visualApprovalTopic } from "../../src/core/guards/design.ts";
import type { Run } from "../../src/core/store.ts";
import { optionScreenshotPayload } from "../../src/core/visual-comparison.ts";
import { REPO } from "../reconcile-fixture.ts";
import { createFlowFixture, HEAD, type FlowFixture } from "./flow-fixture.ts";

const FEATURE = "design/gallery/how-it-works";
const SPEC = `${FEATURE}/spec.md`;
const DESIGNER = "designer@foreman.invalid";

async function end(f: FlowFixture, run: Run) {
  await f.store.endRun(run.id, {
    endedAt: f.clock.now(),
    outcome: "success",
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

/** A design item in Finishing design, option2 approved, whose Designer run just ended with a spec. */
async function specWritten(specFiles: string[] = [SPEC]) {
  const f = await createFlowFixture();
  await f.live();
  await f.setting("designer_identity", DESIGNER);
  const node = await f.node("finishing_design", {
    track: "design",
    ownerRole: "designer",
  });
  await f.evidence(
    node.id,
    "screenshot",
    optionScreenshotPayload({
      option: "option2",
      path: `${FEATURE}/options/option2`,
      file: "options/option2.png",
      sha256: "e".repeat(64),
      width: 300,
      height: 200,
      regions: [
        {
          component: "how-it-works",
          variant: null,
          x: 0,
          y: 0,
          width: 10,
          height: 10,
        },
      ],
    }),
    { commitSha: "c".repeat(40) },
  );
  await f.store.insertDecision({
    id: f.deps.ids.next(),
    projectId: f.projectId,
    nodeId: node.id,
    kind: "approval",
    scope: {
      topicKey: visualApprovalTopic(node.id),
      outcome: "approved",
      option: "option2",
    },
    textVerbatim: "",
    byActor: "didi",
    recordedAt: f.clock.now(),
  });
  await f.evidence(
    node.id,
    "ci_run",
    { conclusion: "success", pr: 8, changedPaths: [] },
    { commitSha: "a".repeat(40) },
  );
  f.github.putPullRequest({
    repo: REPO,
    number: 8,
    state: "open",
    merged: false,
    mergeCommitSha: null,
    headSha: HEAD,
    headBranch: `foreman/${node.id}`,
    headRepo: REPO,
    author: "foreman-designer[bot]",
  });
  f.github.setChangedPaths(REPO, 8, specFiles);
  f.github.setPullCommits(REPO, 8, [
    { sha: "3".repeat(40), authorEmail: DESIGNER, paths: specFiles },
  ]);
  f.advanceMinutes(1);
  const run = await f.run(node.id, "designer");
  await f.evidence(
    node.id,
    "dispatch_record",
    { repo: REPO, branch: `foreman/${node.id}` },
    { runId: run.id },
  );
  f.advanceMinutes(10);
  await end(f, run);
  return { f, node, run };
}

describe("no spec step after a Designer run since D-550 (flow: fake adapters, D-503, D-502)", () => {
  it("records no spec in Finishing design, and the report asks for the move into In QA review", async () => {
    const { f, node, run } = await specWritten();
    const after = await reportedMoveAndFixRound(f.deps, run.id);
    expect(after).not.toHaveProperty("spec");
    // No screen lock on the head: the move waits for it, as for any other refusal.
    expect(after).toMatchObject({
      move: {
        requested: true,
        outcome: "rejected",
        toState: "in_qa_review",
        failedGuards: expect.arrayContaining(["approved_screens_locked_on_head"]),
      },
    });
    expect(await f.store.listEvidence({ nodeId: node.id, kind: "spec_paths" })).toEqual(
      [],
    );
    expect((await f.store.getNode(node.id))?.state).toBe("finishing_design");
  });

  it("reads nothing from GitHub for a spec", async () => {
    const { f, run } = await specWritten();
    const failing = {
      ...f.deps,
      github: {
        ...f.deps.github,
        listChangedPaths: () => Promise.reject(new Error("GitHub said no")),
        listPathCommits: () => Promise.reject(new Error("GitHub said no")),
      },
    };
    const after = await reportedMoveAndFixRound(failing, run.id);
    expect(after).not.toHaveProperty("spec");
    expect(after).toMatchObject({ move: { requested: true, outcome: "rejected" } });
  });
});

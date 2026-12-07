// Seam: the run-end step after a Designer run (flows/lib/builder-runs.ts) with fake adapters on the
// memory store and the real machine-2 contracts and guards (D-503, D-502). The runner records the
// spec the run left before its report asks for the move, so the spec step can pass at last: the
// item moves into Building components and the Designer's build run starts. The record's own rules
// are in test/spec-record.test.ts.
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

/** A design item in Writing spec, option2 approved, whose Designer run just ended with its spec. */
async function specWritten(specFiles: string[] = [SPEC]) {
  const f = await createFlowFixture();
  await f.live();
  await f.setting("designer_identity", DESIGNER);
  const node = await f.node("writing_spec", { track: "design", ownerRole: "designer" });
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

describe("the spec step after a Designer run (flow: fake adapters, D-503, D-502)", () => {
  it("records the spec, takes the move into Building components and starts the Designer's build run", async () => {
    const { f, node, run } = await specWritten();
    const after = await reportedMoveAndFixRound(f.deps, run.id);
    expect(after).toMatchObject({
      spec: { step: "recorded", headSha: HEAD },
      move: { requested: true, outcome: "applied", toState: "building_components" },
      builderRuns: [{ nodeId: node.id, role: "designer", cause: "next_step" }],
    });
    expect((await f.store.getNode(node.id))?.state).toBe("building_components");
    expect(f.tasksFor.at(-1)?.input).toContain(
      "## The item's state\n\nbuilding_components (Building components).",
    );
    // The build step is no spec step: the wrapper saves all the run's work (D-535).
    expect(f.tasksFor.at(-1)).not.toHaveProperty("specStep");
  });

  it("records nothing for a spec outside the feature folder, so the report is refused and counted, as before", async () => {
    const { f, node, run } = await specWritten(["design/gallery/how-it-works-spec.md"]);
    const after = await reportedMoveAndFixRound(f.deps, run.id);
    expect(after).toMatchObject({
      spec: { step: "no_spec_file" },
      move: {
        requested: true,
        outcome: "rejected",
        failedGuards: expect.arrayContaining(["spec_edited_by_designer_only"]),
      },
    });
    expect((await f.store.getNode(node.id))?.state).toBe("writing_spec");
  });

  it("reports a GitHub read that threw as failed, and the report goes on as before", async () => {
    const { f, run } = await specWritten();
    f.github.setChangedPaths(REPO, 8, []);
    const failing = {
      ...f.deps,
      github: {
        ...f.deps.github,
        listChangedPaths: () => Promise.reject(new Error("GitHub said no")),
      },
    };
    expect(await reportedMoveAndFixRound(failing, run.id)).toMatchObject({
      spec: "failed",
      move: { requested: true, outcome: "rejected" },
    });
  });
});

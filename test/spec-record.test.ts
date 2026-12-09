// Seam: unit, on the memory store with the real machine-2 contracts and guards and the fake
// GitHub. The runner's record of the Designer's spec (src/core/spec-record.ts, D-503). Since
// ADR 0120 slice 5b (D-550) no state's move needs it: Writing spec and its guards are gone, so it
// records nothing, whatever the item's state. Slice 6 removes it; until then these tests show it
// stays inert, and keep its pure helpers tested. The run-end flow's side is in
// test/flows/spec-record-flows.test.ts.
import { describe, expect, it } from "vitest";

import { visualApprovalTopic } from "../src/core/guards/design.ts";
import {
  createSpecRecords,
  featureFolderOf,
  specPathsIn,
  specStates,
} from "../src/core/spec-record.ts";
import type { Run } from "../src/core/store.ts";
import { optionScreenshotPayload } from "../src/core/visual-comparison.ts";
import { createReconcileFixture, HEAD, machine2, REPO } from "./reconcile-fixture.ts";

const FEATURE = "design/gallery/how-it-works";
const SPEC = `${FEATURE}/spec.md`;
const MOCKUP = `${FEATURE}/mockups/centered.png`;
const OPTION_PATH = `${FEATURE}/options/option2`;
const CAPTURED = "c".repeat(40);
const DESIGNER = "designer@foreman.invalid";

type Fixture = Awaited<ReturnType<typeof createReconcileFixture>>;

async function end(
  f: Fixture,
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

/**
 * A design item in `state` (Finishing design unless given) after Didi approved option2, which
 * marks `how-it-works`, with its pull request 8 open at HEAD carrying a spec, and a Designer run
 * that ended `success` in that state: everything the spec record used to read.
 */
async function writingSpec(
  options: {
    changed?: string[];
    outcome?: Run["outcome"];
    approved?: boolean;
    /** Minutes after the fixture's start that the item entered its state. */
    enteredAt?: number;
    state?: string;
  } = {},
) {
  const f = await createReconcileFixture();
  await f.setting("dry_run", false);
  await f.setting("designer_identity", DESIGNER);
  const node = await f.node(options.state ?? "finishing_design", {
    track: "design",
    ownerRole: "designer",
    ...(options.enteredAt !== undefined
      ? { stateSince: new Date(f.clock.now().getTime() + options.enteredAt * 60_000) }
      : {}),
  });
  await f.evidence(
    node.id,
    "screenshot",
    optionScreenshotPayload({
      option: "option2",
      path: OPTION_PATH,
      file: "options/option2.png",
      sha256: "e".repeat(64),
      width: 300,
      height: 200,
      regions: [
        {
          component: "how-it-works",
          variant: "centered-circles",
          x: 0,
          y: 0,
          width: 10,
          height: 10,
        },
        {
          component: "how-it-works",
          variant: null,
          x: 0,
          y: 20,
          width: 10,
          height: 10,
        },
      ],
    }),
    { commitSha: CAPTURED },
  );
  if (options.approved !== false) {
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
  }
  await f.evidence(
    node.id,
    "ci_run",
    { conclusion: "failure", pr: 8, changedPaths: [] },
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
  f.github.setChangedPaths(
    REPO,
    8,
    options.changed ?? [
      "design/README.md",
      SPEC,
      MOCKUP,
      `${FEATURE}/options/option2/index.html`,
      `${FEATURE}/options/option3/index.html`,
    ],
  );
  f.github.setPullCommits(REPO, 8, [
    {
      sha: "1".repeat(40),
      authorEmail: DESIGNER,
      paths: [`${FEATURE}/options/option2/index.html`],
    },
    { sha: "2".repeat(40), authorEmail: "diadem@example.test", paths: ["src/main.ts"] },
    { sha: "3".repeat(40), authorEmail: DESIGNER, paths: [SPEC, MOCKUP] },
  ]);
  f.advanceMinutes(1);
  const run = await f.run(node.id, "designer");
  f.advanceMinutes(10);
  await end(f, run, options.outcome ?? "success");
  return { f, node, run, records: createSpecRecords(f.deps) };
}

describe("the runner's record of the Designer's spec, inert since D-550 (unit: D-503)", () => {
  it("records nothing in Finishing design, or in the old Writing spec, though the pull request carries a spec", async () => {
    for (const state of ["finishing_design", "writing_spec"]) {
      const { f, node, run, records } = await writingSpec({ state });
      expect(await records.record(run.id), state).toEqual({
        runId: run.id,
        step: "not_writing_spec",
      });
      expect(
        await f.store.listEvidence({ nodeId: node.id, kind: "spec_paths" }),
        state,
      ).toEqual([]);
    }
  });

  it("records nothing for a run that did not end success", async () => {
    const { run, records } = await writingSpec({ outcome: "fail" });
    expect(await records.record(run.id)).toEqual({
      runId: run.id,
      step: "not_designer_success",
    });
  });
});

describe("the spec step's states (unit: D-535)", () => {
  it("is no state in the real contracts since D-550: no move needs the spec record", () => {
    expect([...specStates(machine2())]).toEqual([]);
  });
});

describe("the spec's files (unit: D-503)", () => {
  it("takes the feature folder from an option folder", () => {
    expect(featureFolderOf(OPTION_PATH)).toBe(FEATURE);
    expect(featureFolderOf("design/gallery/how-it-works")).toBeNull();
  });

  it("keeps the feature folder's files, never its options or another feature's", () => {
    expect(
      specPathsIn(FEATURE, [
        SPEC,
        SPEC,
        MOCKUP,
        `${FEATURE}/options/option2/index.html`,
        "design/gallery/how-it-works-spec.md",
        "design/gallery/how-it-works-two/spec.md",
        "design/README.md",
      ]),
    ).toEqual([MOCKUP, SPEC]);
  });
});

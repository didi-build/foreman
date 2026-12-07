// Seam: unit, on the memory store with the real machine-2 contracts and guards and the fake
// GitHub. The runner's record of the Designer's spec (src/core/spec-record.ts, D-503): what it
// reads and records at the pull request's head, when it records nothing, and that the spec
// step's guards then decide from it. The run-end flow's use of it, with the move and the
// Designer's build run, is in test/flows/spec-record-flows.test.ts.
import { describe, expect, it } from "vitest";

import { createLibrary } from "../src/core/library.ts";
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
 * A design item in Writing spec after Didi approved option2, which marks `how-it-works`, with its
 * pull request 8 open at HEAD and a Designer run that ended `success` in that state.
 */
async function writingSpec(
  options: {
    changed?: string[];
    outcome?: Run["outcome"];
    approved?: boolean;
    /** Minutes after the fixture's start that the item entered Writing spec. */
    enteredAt?: number;
  } = {},
) {
  const f = await createReconcileFixture();
  await f.setting("dry_run", false);
  await f.setting("designer_identity", DESIGNER);
  const node = await f.node("writing_spec", {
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

/** The spec step's guards, as the move out of Writing spec checks them, without writing. */
async function specGuards(f: Fixture, nodeId: string) {
  const check = await createLibrary(f.deps).checkTransition({
    nodeId,
    toState: "building_components",
    trigger: { kind: "bot_report", ref: "check" },
    actor: { kind: "runner", id: "test" },
  });
  return Object.fromEntries(check.guardReport.map((g) => [g.name, g.pass]));
}

describe("the runner's record of the Designer's spec (unit: D-503)", () => {
  it("records the spec's files, the commits that changed them and the approved option's components, on the head", async () => {
    const { f, node, run, records } = await writingSpec();
    expect(await specGuards(f, node.id)).toMatchObject({
      spec_edited_by_designer_only: false,
      scope_matches_plan: false,
    });
    const step = await records.record(run.id);
    expect(step).toMatchObject({ runId: run.id, step: "recorded", headSha: HEAD });
    const [spec] = await f.store.listEvidence({ nodeId: node.id, kind: "spec_paths" });
    expect(spec).toMatchObject({
      runId: run.id,
      commitSha: HEAD,
      recordedBy: "runner",
      ref: `runner:spec_paths:${HEAD}:${run.id}`,
      payload: {
        paths: [MOCKUP, SPEC],
        components: ["how-it-works"],
        commits: [{ sha: "3".repeat(40), author: DESIGNER }],
        newFeatures: [],
        newFlows: [],
      },
    });
    expect(await specGuards(f, node.id)).toMatchObject({
      spec_edited_by_designer_only: true,
      scope_matches_plan: true,
    });
    // Once per run and head.
    expect(await records.record(run.id)).toEqual({
      runId: run.id,
      step: "already_recorded",
    });
    expect(
      await f.store.listEvidence({ nodeId: node.id, kind: "spec_paths" }),
    ).toHaveLength(1);
  });

  it("records a spec someone else edited, which the authorship guard then refuses", async () => {
    const { f, node, run, records } = await writingSpec();
    f.github.setPullCommits(REPO, 8, [
      { sha: "3".repeat(40), authorEmail: DESIGNER, paths: [SPEC] },
      { sha: "4".repeat(40), authorEmail: "developer@foreman.invalid", paths: [SPEC] },
    ]);
    expect(await records.record(run.id)).toMatchObject({ step: "recorded" });
    expect(await specGuards(f, node.id)).toMatchObject({
      spec_edited_by_designer_only: false,
      scope_matches_plan: true,
    });
  });

  it("records nothing when the spec is not at the feature folder's spec.md, as form-trial's first spec was not", async () => {
    const { f, node, run, records } = await writingSpec({
      changed: ["design/README.md", "design/gallery/how-it-works-spec.md", MOCKUP],
    });
    expect(await records.record(run.id)).toEqual({
      runId: run.id,
      step: "no_spec_file",
    });
    expect(await f.store.listEvidence({ nodeId: node.id, kind: "spec_paths" })).toEqual(
      [],
    );
  });

  it.each([
    [
      "a run that did not end success",
      { outcome: "fail" as const },
      "not_designer_success",
    ],
  ])("records nothing for %s", async (_label, options, step) => {
    const { run, records } = await writingSpec(options);
    expect(await records.record(run.id)).toEqual({ runId: run.id, step });
  });

  it("records nothing for a run that started before the item entered its state, or an item in another state", async () => {
    // The run starts a minute after the fixture's start; the item entered its state after that.
    const stale = await writingSpec({ enteredAt: 5 });
    expect(await stale.records.record(stale.run.id)).toEqual({
      runId: stale.run.id,
      step: "stale",
    });

    const { f, records } = await writingSpec();
    const other = await f.node("building_components", { track: "design" });
    const built = await f.run(other.id, "designer");
    await end(f, built);
    expect(await records.record(built.id)).toEqual({
      runId: built.id,
      step: "not_writing_spec",
    });
  });

  it("records nothing with no open pull request or no approved option", async () => {
    const closed = await writingSpec();
    closed.f.github.merge(REPO, 8, "f".repeat(40));
    expect(await closed.records.record(closed.run.id)).toEqual({
      runId: closed.run.id,
      step: "no_pull_request",
    });

    const unapproved = await writingSpec({ approved: false });
    expect(await unapproved.records.record(unapproved.run.id)).toEqual({
      runId: unapproved.run.id,
      step: "no_approved_option",
    });
  });
});

describe("the spec step's states (unit: D-535)", () => {
  it("is Writing spec alone in the real contracts: the state whose move needs the spec record", () => {
    expect([...specStates(machine2())]).toEqual(["writing_spec"]);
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

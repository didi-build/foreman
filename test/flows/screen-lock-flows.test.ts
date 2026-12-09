// Seam: the screen lock in the flows (ADR 0120 slice 4, D-546), with fake adapters on the memory
// store and the real contracts and guards. The ingest flow records the lock when it records CI's
// end on the head of a design item In QA review whose approved option has screens, beside the
// gallery report and before the advance; the reconcile flow's live passes record it when the
// ingest flow did not (CI's bundle came later); and an item whose approved option is a page, as
// every item is today, gets nothing new from either. Synthetic data only; no Windmill, no GitHub
// and no network.
import { describe, expect, it } from "vitest";

import { run as ingestFlow } from "../../flows/ingest-delivery.ts";
import type { FlowDeps } from "../../flows/lib/compose.ts";
import { run as reconcileFlow } from "../../flows/reconcile.ts";
import type { CheckRun } from "../../src/core/github.ts";
import { screenLockRef } from "../../src/core/screen-lock.ts";
import { DEVELOPER_APP } from "../reconcile-fixture.ts";
import { BUILD, BUILD_PATHS, REPO, setupLock } from "../screen-lock-fixture.ts";
import { createFlowFixture } from "./flow-fixture.ts";

const DESIGNER_APP = "foreman-designer[bot]";
const BRANCH = "foreman/design-item";
const PR = 7;

let checkRunIds = 9100;
const checks = (): CheckRun[] => [
  {
    id: ++checkRunIds,
    name: "build",
    status: "completed",
    conclusion: "success",
    appSlug: "github-actions",
  },
];

/**
 * A design item In QA review after Didi approved option a, its PR on the dispatched branch at the
 * build head with CI green there; CI's end on that head is not recorded yet.
 */
async function setup(options: { screens?: boolean } = {}) {
  const f = await createFlowFixture();
  await f.live();
  const t = await setupLock(f, {
    screenshots: f.screenshots,
    buildCi: false,
    ...(options.screens === false ? { screens: false } : {}),
  });
  const deps: FlowDeps = { ...f.deps, appLogins: [DEVELOPER_APP, DESIGNER_APP] };
  await f.evidence(t.nodeId, "dispatch_record", { repo: REPO, branch: BRANCH });
  f.github.putPullRequest({
    repo: REPO,
    number: PR,
    state: "open",
    merged: false,
    mergeCommitSha: null,
    headSha: BUILD,
    headBranch: BRANCH,
    headRepo: REPO,
    author: DESIGNER_APP,
  });
  f.github.setChangedPaths(REPO, PR, BUILD_PATHS);
  f.github.setCheckRuns(REPO, BUILD, checks());
  const ciEnds = (deliveryId: string) =>
    ingestFlow(deps, {
      deliveryId,
      event: "check_suite",
      action: "completed",
      repo: REPO,
      pullRequests: [PR],
      headSha: BUILD,
    });
  const comparisons = () =>
    f.store.listEvidence({ nodeId: t.nodeId, kind: "visual_comparison" });
  return { f, t, deps, ciEnds, comparisons };
}

describe("the screen lock in the ingest and reconcile flows (flow: fake adapters, ADR 0120 slice 4)", () => {
  it("records the lock when the ingest flow records CI's end on the head, and nothing more for a replay", async () => {
    const { t, ciEnds, comparisons } = await setup();
    t.putHead(t.approvedScreens());
    const result = await ciEnds("d-1");
    expect(result).toMatchObject({
      outcome: "recorded",
      finishedCi: [{ nodeId: t.nodeId, commitSha: BUILD }],
      afterCi: [
        {
          nodeId: t.nodeId,
          screenLock: [
            { nodeId: t.nodeId, step: "recorded", headSha: BUILD, outcome: "match" },
          ],
        },
      ],
    });
    expect(await comparisons()).toMatchObject([
      {
        commitSha: BUILD,
        ref: screenLockRef(BUILD),
        recordedBy: "runner",
        runId: null,
        payload: { method: "pixel_exact", pass: true, outcome: "match", option: "a" },
      },
    ]);
    expect(await ciEnds("d-2")).toMatchObject({ outcome: "ignored", afterCi: [] });
    expect(await comparisons()).toHaveLength(1);
  });

  it("records a lock that differs, which QA's fail move then reads (D-252)", async () => {
    const { t, ciEnds, comparisons } = await setup();
    t.putHead([{ screen: t.approvedScreens()[0]!.screen }]);
    expect(await ciEnds("d-1")).toMatchObject({
      afterCi: [{ screenLock: [{ step: "recorded", outcome: "differs" }] }],
    });
    expect(await comparisons()).toMatchObject([
      { payload: { pass: false, outcome: "differs" } },
    ]);
  });

  it("records the lock in the reconcile flow's live passes when the ingest flow could not, once", async () => {
    const { f, t, ciEnds, comparisons } = await setup();
    // CI's end arrives before the screens bundle can be read.
    expect(await ciEnds("d-1")).toMatchObject({
      afterCi: [
        {
          nodeId: t.nodeId,
          screenLock: [{ nodeId: t.nodeId, step: "bundle_missing" }],
        },
      ],
    });
    expect(await comparisons()).toEqual([]);
    t.putHead(t.approvedScreens());
    f.advanceMinutes(120);
    const first = await reconcileFlow(f.deps);
    expect(first.screenLocks).toEqual([
      {
        nodeId: t.nodeId,
        step: "recorded",
        evidenceId: expect.any(String),
        headSha: BUILD,
        outcome: "match",
      },
    ]);
    expect(await comparisons()).toHaveLength(1);
    f.advanceMinutes(120);
    expect((await reconcileFlow(f.deps)).screenLocks).toEqual([
      { nodeId: t.nodeId, step: "already_recorded" },
    ]);
    expect(await comparisons()).toHaveLength(1);
  });

  it("gives an item whose approved option is a page nothing new: no lock step after CI's end and no record", async () => {
    const { f, t, ciEnds, comparisons } = await setup({ screens: false });
    const result = await ciEnds("d-1");
    expect(result).toMatchObject({
      outcome: "recorded",
      afterCi: [{ nodeId: t.nodeId }],
    });
    expect(result.outcome === "recorded" && result.afterCi[0]).not.toHaveProperty(
      "screenLock",
    );
    f.advanceMinutes(120);
    expect((await reconcileFlow(f.deps)).screenLocks).toEqual([
      { nodeId: t.nodeId, step: "no_locked_screens" },
    ]);
    expect(await comparisons()).toEqual([]);
    expect(f.screenshots.reads.filter((r) => r.endsWith(`${BUILD}:screens`))).toEqual(
      [],
    );
  });
});

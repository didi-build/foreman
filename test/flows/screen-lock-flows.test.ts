// Seam: the screen lock in the flows (ADR 0120 slice 4, D-546), with fake adapters on the memory
// store and the real contracts and guards. The ingest flow records the lock when it records CI's
// end on the head of a design item In QA review whose approved option has screens, beside the
// gallery report and before the advance; the reconcile flow's live passes record it when the
// ingest flow did not (CI's bundle came later); and an item whose approved option is a page, as
// every item is today, gets nothing new from either. Then the lock's comment on the pull request
// (ADR 0121 slice 1, D-557), through recording stand-ins for the image write and the QA App's
// comment post: one post per head from the ingest flow, a refusal included; from the backstop,
// a result it records and never a refusal; nothing under the kill switch or in dry run; and a post
// that fails never fails the step. Synthetic data only; no Windmill, no GitHub and no network.
import { describe, expect, it } from "vitest";

import { run as ingestFlow } from "../../flows/ingest-delivery.ts";
import type { FlowDeps } from "../../flows/lib/compose.ts";
import { run as reconcileFlow } from "../../flows/reconcile.ts";
import type { CheckRun } from "../../src/core/github.ts";
import {
  IMAGES_NOT_STORED,
  LOCK_COMMENT_MARKER,
} from "../../src/core/screen-lock-report.ts";
import { LOCK_REFUSAL_TEXT, screenLockRef } from "../../src/core/screen-lock.ts";
import { paintBox } from "../../src/core/visual-diff.ts";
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
  /** The lock's comments posted on the pull request, by their marker. */
  const lockComments = () =>
    f.qaReports.comments.filter((c) => c.body.startsWith(LOCK_COMMENT_MARKER));
  return { f, t, deps, ciEnds, comparisons, lockComments };
}

describe("the screen lock in the ingest and reconcile flows (flow: fake adapters, ADR 0120 slice 4)", () => {
  it("records the lock when the ingest flow records CI's end on the head, and nothing more for a replay", async () => {
    const { f, t, ciEnds, comparisons, lockComments } = await setup();
    t.putHead(t.approvedScreens());
    const result = await ciEnds("d-1");
    expect(result).toMatchObject({
      outcome: "recorded",
      finishedCi: [{ nodeId: t.nodeId, commitSha: BUILD }],
      afterCi: [
        {
          nodeId: t.nodeId,
          screenLock: [
            {
              nodeId: t.nodeId,
              step: "recorded",
              headSha: BUILD,
              outcome: "match",
              report: { step: "posted", pullRequest: PR, comment: { posted: true } },
            },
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
    // One comment for the head, with no image to write for a match.
    expect(lockComments().map((c) => [c.repo, c.pullRequest])).toEqual([[REPO, PR]]);
    expect(f.screenLockImages.writes).toEqual([]);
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
    const { f, t, ciEnds, comparisons, lockComments } = await setup();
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
        report: { step: "posted", pullRequest: PR, comment: { posted: true } },
      },
    ]);
    expect(await comparisons()).toHaveLength(1);
    f.advanceMinutes(120);
    expect((await reconcileFlow(f.deps)).screenLocks).toEqual([
      { nodeId: t.nodeId, step: "already_recorded" },
    ]);
    expect(await comparisons()).toHaveLength(1);
    // The wait posted nothing; the backstop's record posted one comment.
    expect(lockComments()).toHaveLength(1);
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
    expect(f.qaReports.comments).toEqual([]);
    expect(f.screenLockImages.writes).toEqual([]);
  });

  it("posts one comment for a head that differs, with its images written first and linked at their commit (ADR 0121)", async () => {
    const { f, t, ciEnds, lockComments } = await setup();
    const [home, settings] = t.approvedScreens() as [
      { screen: string },
      { screen: string },
    ];
    t.putHead([
      {
        screen: home.screen,
        raster: paintBox(
          t.approved(home.screen),
          { x: 40, y: 60, width: 8, height: 4 },
          [0, 0, 0, 255],
        ),
      },
      settings,
    ]);
    const result = await ciEnds("d-1");
    expect(result).toMatchObject({
      afterCi: [
        {
          screenLock: [
            {
              step: "recorded",
              outcome: "differs",
              report: {
                step: "posted",
                pullRequest: PR,
                images: { written: true },
                comment: { posted: true },
              },
            },
          ],
        },
      ],
    });
    expect(f.screenLockImages.writes).toHaveLength(1);
    const [write] = f.screenLockImages.writes as [
      (typeof f.screenLockImages.writes)[0],
    ];
    expect([write.repo, write.pullRequest, write.files.length]).toEqual([REPO, PR, 2]);
    const comment = lockComments()[0]!;
    for (const file of write.files) {
      expect(comment.body).toContain(
        `https://raw.githubusercontent.com/${REPO}/${write.commitSha}/${file.path}`,
      );
    }
    expect(comment.body).toContain("outlined in magenta in both images");
    // The same head again from the reconcile backstop: already recorded, nothing posted.
    f.advanceMinutes(120);
    expect((await reconcileFlow(f.deps)).screenLocks).toEqual([
      { nodeId: t.nodeId, step: "already_recorded" },
    ]);
    expect(lockComments()).toHaveLength(1);
    expect(f.screenLockImages.writes).toHaveLength(1);
  });

  it("posts a refusal once, from the ingest flow, and the backstop's repeats of it post nothing", async () => {
    const { f, t, ciEnds, comparisons, lockComments } = await setup();
    t.putHead(t.approvedScreens(), { renderer: null });
    expect(await ciEnds("d-1")).toMatchObject({
      afterCi: [
        {
          screenLock: [
            {
              step: "refused",
              reason: "renderer_unknown",
              report: { step: "posted", pullRequest: PR, comment: { posted: true } },
            },
          ],
        },
      ],
    });
    expect(lockComments().map((c) => c.body)).toEqual([
      expect.stringContaining(`Why: ${LOCK_REFUSAL_TEXT.renderer_unknown}.`),
    ]);
    for (let pass = 0; pass < 2; pass++) {
      f.advanceMinutes(120);
      expect((await reconcileFlow(f.deps)).screenLocks).toEqual([
        {
          nodeId: t.nodeId,
          step: "refused",
          reason: "renderer_unknown",
          text: LOCK_REFUSAL_TEXT.renderer_unknown,
        },
      ]);
    }
    expect(lockComments()).toHaveLength(1);
    expect(await comparisons()).toEqual([]);
    expect(f.screenLockImages.writes).toEqual([]);
  });

  it("posts nothing under the kill switch or in dry run, from the ingest flow or the backstop", async () => {
    for (const hold of ["kill_switch", "dry_run"] as const) {
      const { f, t, ciEnds, comparisons } = await setup();
      t.putHead([{ screen: t.approvedScreens()[0]!.screen }]);
      if (hold === "kill_switch") await f.killed();
      else await f.setting("dry_run", true);
      const result = await ciEnds("d-1");
      expect(result.outcome === "recorded" && result.afterCi[0]).not.toHaveProperty(
        "screenLock",
      );
      f.advanceMinutes(120);
      expect((await reconcileFlow(f.deps)).screenLocks).toBeNull();
      expect(await comparisons()).toEqual([]);
      expect([f.qaReports.comments, f.screenLockImages.writes]).toEqual([[], []]);
    }
  });

  it("keeps a recorded result when its post fails: the step carries the fixed reasons, and the evidence stands", async () => {
    const { f, t, ciEnds, comparisons } = await setup();
    f.screenLockImages.refuse = "the runner App's screen lock image token was refused";
    f.qaReports.refuse = "GitHub answered the comment with 403";
    t.putHead([{ screen: t.approvedScreens()[0]!.screen }]);
    expect(await ciEnds("d-1")).toMatchObject({
      afterCi: [
        {
          nodeId: t.nodeId,
          screenLock: [
            {
              nodeId: t.nodeId,
              step: "recorded",
              outcome: "differs",
              report: {
                step: "posted",
                pullRequest: PR,
                images: {
                  written: false,
                  reason: "the runner App's screen lock image token was refused",
                },
                comment: {
                  posted: false,
                  reason: "GitHub answered the comment with 403",
                },
              },
            },
          ],
        },
      ],
    });
    expect(await comparisons()).toMatchObject([
      { payload: { pass: false, outcome: "differs" } },
    ]);
    // The comment was still asked for, with no image and the fixed sentence.
    expect(f.qaReports.comments.map((c) => c.body)).toEqual([
      expect.stringContaining(IMAGES_NOT_STORED),
    ]);
  });
});

// Unit seam: the screen lock (ADR 0120 slice 4, D-546) on the memory store with the real contracts
// and guards, a fake screenshot port, the fixture's clock and ids, and synthetic PNGs. The baseline
// is what option capture recorded for the option Didi approved, so each test starts from a real
// capture and a real approval (./screen-lock-fixture.ts). Covers a head whose approved screens
// match, in the option's folder and under `screens/`; one pixel, another size and a missing
// screen, each recorded as `differs` with one fixed finding; the refusals that record nothing (a
// screen rendered twice, another renderer, D-279, an unreadable or invalid bundle, a PNG that does
// not check out); no bundle yet; an item whose approved option has no screens, which gets nothing;
// once per head; the fingerprint computed from the decoded pixels; the switches; the readers that
// already act on a `visual_comparison` (D-252), which read the lock's row unchanged; and what
// `see` hands the comment on the pull request, with the same step and row (ADR 0121).
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";

import { describe, expect, it } from "vitest";

import { encodePng, pngCodec } from "../src/adapters/screenshots/png.ts";
import { readVisualComparison } from "../src/core/guards/evidence.ts";
import { GUARDS } from "../src/core/guards/index.ts";
import { createRunReports } from "../src/core/run-reports.ts";
import { reconcile } from "../src/core/reconcile.ts";
import {
  createScreenLocks,
  LOCK_FINDING_TEXT,
  LOCK_REFUSAL_TEXT,
  lockBaseline,
  PIXEL_EXACT,
  screenLockRef,
  type LockDifference,
  type SeenScreen,
} from "../src/core/screen-lock.ts";
import { rasterFingerprint, type Renderer } from "../src/core/screenshot-manifest.ts";
import type { Json } from "../src/core/store.ts";
import { paintBox, solidRaster, type Raster } from "../src/core/visual-diff.ts";
import { SCREENS_RENDERER, screenRaster } from "./option-capture-fixture.ts";
import { createReconcileFixture } from "./reconcile-fixture.ts";
import {
  APPROVED_PATH,
  BUILD,
  HEAD,
  LOCKED,
  OTHER_PATH,
  REPO,
  setupLock,
  type HeadScreen,
  type LockSetup,
} from "./screen-lock-fixture.ts";

const NEXT = "d".repeat(40);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const [HOME, SETTINGS] = LOCKED as [string, string];

async function setup(options: Parameters<typeof setupLock>[1] = {}) {
  const f = await createReconcileFixture();
  const t = await setupLock(f, options);
  // Only the lock's own reads from here on.
  t.screenshots.reads.length = 0;
  const locks = createScreenLocks({
    ...f.deps,
    screenshots: t.screenshots,
    png: pngCodec,
  });
  const rows = () =>
    f.store.listEvidence({ nodeId: t.nodeId, kind: "visual_comparison" });
  const node = async () => {
    const found = await f.store.getNode(t.nodeId);
    if (!found) throw new Error("no item");
    return found;
  };
  const guard = async (name: string) =>
    GUARDS[name]!({ node: await node(), store: f.store });
  return { f, t, locks, rows, guard };
}

/** One entry of the lock's record. */
const entry = (screen: string, difference: LockDifference | null = null) => ({
  component: screen,
  variant: "phone",
  result: difference === null ? "match" : "differs",
  findings:
    difference === null ? [] : [{ what: LOCK_FINDING_TEXT[difference], specLine: "" }],
});

/** The same pixels with other bytes: a `tEXt` chunk after the header, which decoding skips. */
function withTextChunk(png: Uint8Array): Uint8Array {
  const body = Buffer.concat([
    Buffer.from("tEXt"),
    Buffer.from("Comment\0screen lock test"),
  ]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length - 4, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  // The signature (8 bytes) and the IHDR chunk (4 + 4 + 13 + 4 bytes) come first.
  const at = 33;
  return Buffer.concat([png.subarray(0, at), length, body, crc, png.subarray(at)]);
}

/** A raster as a short value to compare: its size and its pixels' SHA-256. */
const pixelsOf = (raster: Raster | null) =>
  raster === null
    ? null
    : { width: raster.width, height: raster.height, sha256: sha256(raster.data) };

/** What the lock saw of each screen, with each image as `pixelsOf` gives it. */
const sightOf = (screens: readonly SeenScreen[] | undefined) =>
  screens?.map((s) => ({
    ...s,
    head: pixelsOf(s.head),
    approved: pixelsOf(s.approved),
  }));

/** One pixel of a raster in another colour. */
const onePixel = (raster: Raster): Raster =>
  paintBox(raster, { x: 200, y: 300, width: 1, height: 1 }, [0, 0, 0, 255]);

describe("the screen lock (unit: memory store, fake screenshot port, ADR 0120 slice 4)", () => {
  it("records one pixel-exact visual comparison on the head when every approved screen matches in the option's folder", async () => {
    const { f, t, locks, rows } = await setup();
    t.putHead(t.approvedScreens());
    expect(await locks.due(t.nodeId)).toBe(true);
    const step = await locks.lock(t.nodeId);
    expect(step).toEqual({
      nodeId: t.nodeId,
      step: "recorded",
      evidenceId: expect.any(String),
      headSha: BUILD,
      outcome: "match",
    });
    const recorded = await rows();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      id: (step as { evidenceId: string }).evidenceId,
      kind: "visual_comparison",
      runId: null,
      ref: screenLockRef(BUILD),
      commitSha: BUILD,
      recordedBy: "runner",
      recordedAt: f.clock.now(),
      supersedesId: null,
    });
    // The baseline is option a's capture at HEAD, the commit Didi's request was opened for.
    expect(recorded[0]!.payload).toEqual({
      method: PIXEL_EXACT,
      pass: true,
      outcome: "match",
      option: "a",
      optionCommitSha: HEAD,
      components: [entry(HOME), entry(SETTINGS)],
    });
    // The shape the merge guard, QA's fail move and the escalation count already read.
    expect(readVisualComparison(recorded[0]!.payload)).toEqual({
      pass: true,
      outcome: "match",
      option: "a",
      components: [entry(HOME), entry(SETTINGS)],
    });
    expect(t.screenshots.reads).toEqual([`${REPO}@${BUILD}:screens`]);
    expect(await locks.due(t.nodeId)).toBe(false);
  });

  it("finds the approved screens under screens/ after the move, or one in each place, and never looks in another option's folder", async () => {
    const placements: ((t: LockSetup) => HeadScreen[])[] = [
      (t) => t.approvedScreens("screens"),
      () => [
        { screen: HOME, at: "option" },
        { screen: SETTINGS, at: "screens" },
      ],
    ];
    for (const placed of placements) {
      const { t, locks, rows } = await setup();
      // Option b's folder renders the same screen ids with other pixels; the lock ignores them.
      const other = { name: "b", path: OTHER_PATH };
      t.putHead([
        ...placed(t),
        { screen: HOME, at: other, raster: screenRaster(3) },
        { screen: SETTINGS, at: other, raster: screenRaster(5) },
      ]);
      expect(await locks.lock(t.nodeId)).toMatchObject({
        step: "recorded",
        outcome: "match",
      });
      expect((await rows())[0]!.payload).toMatchObject({
        pass: true,
        components: [entry(HOME), entry(SETTINGS)],
      });
    }
  });

  it("records differs with one fixed finding when one pixel differs, and QA's fail and the escalation count read it (D-252)", async () => {
    const { f, t, locks, rows, guard } = await setup();
    expect((await guard("no_failed_qa_verdict_on_head")).pass).toBe(true);
    t.putHead([
      { screen: HOME, raster: onePixel(t.approved(HOME)) },
      { screen: SETTINGS },
    ]);
    expect(await locks.lock(t.nodeId)).toMatchObject({
      step: "recorded",
      outcome: "differs",
    });
    const [row] = await rows();
    expect(row!.payload).toEqual({
      method: PIXEL_EXACT,
      pass: false,
      outcome: "differs",
      option: "a",
      optionCommitSha: HEAD,
      components: [
        // The changed area: the box around every pixel that differs from the approved image,
        // read from the capture commit's bundle (ADR 0120 section 6.6, D-550).
        {
          ...entry(HOME, "pixels_differ"),
          changedArea: { x: 200, y: 300, width: 1, height: 1 },
        },
        entry(SETTINGS),
      ],
    });
    // A comparison that differs with a finding is QA failing the head: the fail move's guard
    // passes, the done report's guard refuses, and at the round cap the item escalates.
    expect(await guard("qa_failed_with_findings")).toMatchObject({
      pass: true,
      evidenceIds: [row!.id],
    });
    expect(await guard("no_failed_qa_verdict_on_head")).toMatchObject({
      pass: false,
      evidenceIds: [row!.id],
    });
    expect((await guard("escalation_trigger_met")).pass).toBe(false);
    await f.store.setCounter(t.nodeId, "qa_round", 2, f.clock.now());
    expect(await guard("escalation_trigger_met")).toMatchObject({
      pass: true,
      evidenceIds: [row!.id],
    });
  });

  it("sends the item back with QA's fail move when QA's report on the head comes after a lock that differs (D-252)", async () => {
    const { f, t, locks } = await setup();
    t.putHead([
      { screen: HOME, raster: onePixel(t.approved(HOME)) },
      { screen: SETTINGS },
    ]);
    expect(await locks.lock(t.nodeId)).toMatchObject({ outcome: "differs" });
    // QA's review passes the head; the merge refuses the lock, and the fail move takes the item.
    const [ci] = await f.store.listEvidence({
      nodeId: t.nodeId,
      kind: "ci_run",
      commitSha: BUILD,
    });
    const qa = await f.run(t.nodeId, "qa", 5, {
      model: "claude-opus-5-5",
      headSha: BUILD,
      endedAt: f.clock.now(),
      outcome: "success",
    });
    await f.evidence(
      t.nodeId,
      "qa_verdict",
      { verdict: "pass", findings: [], evidenceIds: [ci!.id] },
      { commitSha: BUILD, runId: qa.id },
    );
    expect(await createRunReports(f.deps).requestReportedMove(qa.id)).toMatchObject({
      outcome: "applied",
      toState: "finishing_design",
    });
    expect((await f.store.getNode(t.nodeId))?.state).toBe("finishing_design");
    expect(await f.store.getCounter(t.nodeId, "qa_round")).toBe(1);
  });

  it("records differs when a render has another size, or a locked screen is not rendered", async () => {
    const bigger = await setup();
    bigger.t.putHead([
      { screen: HOME },
      { screen: SETTINGS, raster: solidRaster(375, 900, [250, 250, 250, 255]) },
    ]);
    expect(await bigger.locks.lock(bigger.t.nodeId)).toMatchObject({
      outcome: "differs",
    });
    expect((await bigger.rows())[0]!.payload).toMatchObject({
      pass: false,
      outcome: "differs",
      components: [entry(HOME), entry(SETTINGS, "size_differs")],
    });

    // Settings rendered nowhere the lock looks: only in the other option's folder.
    const missing = await setup();
    missing.t.putHead([
      { screen: HOME, at: "screens" },
      { screen: SETTINGS, at: { name: "b", path: OTHER_PATH } },
    ]);
    expect(await missing.locks.lock(missing.t.nodeId)).toMatchObject({
      outcome: "differs",
    });
    expect((await missing.rows())[0]!.payload).toMatchObject({
      components: [entry(HOME), entry(SETTINGS, "not_rendered")],
    });
  });

  it("refuses a locked screen rendered both in the option's folder and under screens/, recording nothing", async () => {
    const { t, locks, rows } = await setup();
    t.putHead([...t.approvedScreens(), { screen: HOME, at: "screens" }]);
    expect(await locks.lock(t.nodeId)).toEqual({
      nodeId: t.nodeId,
      step: "refused",
      reason: "screen_rendered_twice",
      text: LOCK_REFUSAL_TEXT.screen_rendered_twice,
    });
    expect(await rows()).toEqual([]);
    // Twice in one place is a manifest the strict reader rejects.
    t.putHead([...t.approvedScreens(), { screen: HOME, at: "option" }]);
    expect(await locks.lock(t.nodeId)).toMatchObject({ reason: "bundle_invalid" });
    expect(await rows()).toEqual([]);
  });

  it("refuses a renderer the baseline does not share: another image or browser, none at the head, or none pinned", async () => {
    const cases: [{ renderer: Renderer | null }, string][] = [
      [
        { renderer: { ...SCREENS_RENDERER, image: `x/y:1@sha256:${"2".repeat(64)}` } },
        "renderer_changed",
      ],
      [{ renderer: { ...SCREENS_RENDERER, browser: "160.0.1.1" } }, "renderer_changed"],
      [{ renderer: null }, "renderer_unknown"],
      [{ renderer: { ...SCREENS_RENDERER, image: null } }, "renderer_unknown"],
    ];
    for (const [extra, reason] of cases) {
      const { t, locks, rows } = await setup();
      t.putHead(t.approvedScreens(), extra);
      expect(await locks.lock(t.nodeId), JSON.stringify(extra)).toMatchObject({
        step: "refused",
        reason,
      });
      expect(await rows()).toEqual([]);
    }
    // The capture Didi approved named no renderer: the lock cannot tell the screens were drawn
    // alike, so it refuses on every head.
    const unknown = await setup({ captureRenderer: false });
    unknown.t.putHead(unknown.t.approvedScreens());
    expect(await unknown.locks.lock(unknown.t.nodeId)).toMatchObject({
      reason: "renderer_unknown",
    });
    expect(await unknown.rows()).toEqual([]);
  });

  it("refuses a PR that changes the screenshot pipeline, or whose changed paths are not recorded, before reading any bundle (D-279)", async () => {
    const { f, t, locks, rows } = await setup();
    t.putHead(t.approvedScreens(), { sha: NEXT });
    await t.capture.ciAt(NEXT, [], ["scripts/render-screenshots.ts"]);
    expect(await locks.lock(t.nodeId)).toEqual({
      nodeId: t.nodeId,
      step: "refused",
      reason: "screenshot_pipeline_changed",
      text: LOCK_REFUSAL_TEXT.screenshot_pipeline_changed,
    });
    f.advanceMinutes(1);
    await f.evidence(
      t.nodeId,
      "ci_run",
      { conclusion: "success", pr: 7 },
      { commitSha: NEXT },
    );
    expect(await locks.lock(t.nodeId)).toMatchObject({
      reason: "changed_paths_unknown",
    });
    expect(t.screenshots.reads).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it("waits for CI's screens bundle, writing nothing, and records once it is there", async () => {
    const { t, locks, rows } = await setup();
    expect(await locks.due(t.nodeId)).toBe(true);
    expect(await locks.lock(t.nodeId)).toEqual({
      nodeId: t.nodeId,
      step: "bundle_missing",
    });
    expect(await rows()).toEqual([]);
    t.putHead(t.approvedScreens());
    expect(await locks.lock(t.nodeId)).toMatchObject({
      step: "recorded",
      outcome: "match",
    });
  });

  it("refuses a bundle the port cannot read and a manifest the strict reader rejects", async () => {
    const { f, t, rows } = await setup();
    t.putHead(t.approvedScreens());
    const failing = createScreenLocks({
      ...f.deps,
      screenshots: {
        read: () => Promise.reject(new Error("the artifact store is down")),
      },
      png: pngCodec,
    });
    expect(await failing.lock(t.nodeId)).toEqual({
      nodeId: t.nodeId,
      step: "refused",
      reason: "bundle_unreadable",
      text: LOCK_REFUSAL_TEXT.bundle_unreadable,
    });

    const bundle = (await t.screenshots.read(REPO, BUILD, "screens"))!;
    const good = bundle.manifest as { [key: string]: Json };
    const screens = good.screens as { [key: string]: Json }[];
    const files = new Map<string, Uint8Array>();
    for (const s of screens)
      files.set(s.file as string, (await bundle.file(s.file as string))!);
    for (const manifest of [
      { ...good, commit: NEXT },
      { ...good, foremanScreenshots: 1 },
      // The manifest never carries fingerprints: the runner computes them.
      { ...good, screens: screens.map((s) => ({ ...s, fingerprint: "0".repeat(64) })) },
    ]) {
      t.screenshots.put(REPO, BUILD, "screens", { manifest, files });
      const locks = createScreenLocks({
        ...f.deps,
        screenshots: t.screenshots,
        png: pngCodec,
      });
      expect(await locks.lock(t.nodeId)).toMatchObject({
        step: "refused",
        reason: "bundle_invalid",
        text: LOCK_REFUSAL_TEXT.bundle_invalid,
      });
    }
    expect(await rows()).toEqual([]);
  });

  it("refuses a render whose PNG is missing, does not match its SHA-256, or decodes to another size or not at all", async () => {
    const cases: ((t: LockSetup) => Partial<HeadScreen>)[] = [
      () => ({ withoutFile: true }),
      () => ({ sha256: "0".repeat(64) }),
      // Matches its SHA-256, but the pixels are another size than the manifest says.
      () => ({ bytes: encodePng(solidRaster(375, 900, [250, 250, 250, 255])) }),
      () => ({ bytes: new TextEncoder().encode("not a png") }),
      (t) => ({ bytes: encodePng(t.approved(HOME)).subarray(0, 60) }),
    ];
    for (const change of cases) {
      const { t, locks, rows } = await setup();
      t.putHead([{ screen: HOME, ...change(t) }, { screen: SETTINGS }]);
      expect(await locks.lock(t.nodeId)).toEqual({
        nodeId: t.nodeId,
        step: "refused",
        reason: "screen_file_changed",
        text: LOCK_REFUSAL_TEXT.screen_file_changed,
      });
      expect(await rows()).toEqual([]);
    }
  });

  it("computes each fingerprint itself from the pixels its PNG reader decodes, and takes none from the bundle", async () => {
    // The same pixels in other bytes match: the lock compares pixels, not files.
    const same = await setup();
    const bytes = withTextChunk(encodePng(same.t.approved(HOME)));
    expect(sha256(bytes)).not.toBe(sha256(encodePng(same.t.approved(HOME))));
    expect(rasterFingerprint(pngCodec.decode(bytes))).toBe(
      rasterFingerprint(same.t.approved(HOME)),
    );
    same.t.putHead([{ screen: HOME, bytes }, { screen: SETTINGS }]);
    const decoded: string[] = [];
    const spy = createScreenLocks({
      ...same.f.deps,
      screenshots: same.t.screenshots,
      png: {
        decode: (png: Uint8Array) => {
          decoded.push(sha256(png));
          return pngCodec.decode(png);
        },
      },
    });
    expect(await spy.lock(same.t.nodeId)).toMatchObject({ outcome: "match" });
    // One decode per locked render; none for the screen nobody locked.
    expect(decoded).toEqual([
      sha256(bytes),
      sha256(encodePng(same.t.approved(SETTINGS))),
    ]);

    // A reader that sees other pixels in the same files makes both renders differ.
    const other = await setup();
    other.t.putHead(other.t.approvedScreens());
    const shifted = createScreenLocks({
      ...other.f.deps,
      screenshots: other.t.screenshots,
      png: {
        decode: (png: Uint8Array) => {
          const raster = pngCodec.decode(png);
          const data = new Uint8Array(raster.data);
          data[0] = (data[0]! + 1) % 256;
          return { ...raster, data };
        },
      },
    });
    expect(await shifted.lock(other.t.nodeId)).toMatchObject({ outcome: "differs" });
    expect((await other.rows())[0]!.payload).toMatchObject({
      components: [entry(HOME, "pixels_differ"), entry(SETTINGS, "pixels_differ")],
    });
  });

  it("does nothing for an item whose approved option has no screens: it reads no bundle and writes nothing", async () => {
    const { f, t, locks, rows } = await setup({ screens: false });
    // An item captured from option pages before D-552: its option rows carry no screen.
    expect(await lockBaseline(f.store, t.nodeId)).toBeNull();
    expect(await locks.due(t.nodeId)).toBe(false);
    expect(await locks.lock(t.nodeId)).toEqual({
      nodeId: t.nodeId,
      step: "no_locked_screens",
    });
    expect(t.screenshots.reads).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it("locks the screens of the capture Didi approved, and nothing for an item with no approval", async () => {
    const f = await createReconcileFixture();
    const t = await setupLock(f);
    const locks = createScreenLocks({
      ...f.deps,
      screenshots: t.screenshots,
      png: pngCodec,
    });
    const baseline = await lockBaseline(f.store, t.nodeId);
    expect(baseline).toMatchObject({
      option: "a",
      path: APPROVED_PATH,
      captureCommitSha: HEAD,
      screens: [
        { screen: HOME, render: "phone", renderer: SCREENS_RENDERER },
        { screen: SETTINGS, render: "phone", renderer: SCREENS_RENDERER },
      ],
    });
    // A runner screenshot of option a on another commit is not the capture Didi approved.
    await f.evidence(
      t.nodeId,
      "screenshot",
      {
        ...((await f.store.listEvidence({ nodeId: t.nodeId, kind: "screenshot" }))[0]!
          .payload as { [key: string]: Json }),
        fingerprint: "0".repeat(64),
      },
      { commitSha: NEXT },
    );
    expect(await lockBaseline(f.store, t.nodeId)).toEqual(baseline);
    t.putHead(t.approvedScreens());
    expect(await locks.lock(t.nodeId)).toMatchObject({ outcome: "match" });

    // A design item In QA review that no approval names an option for.
    const none = await createReconcileFixture();
    const node = await none.node("in_qa_review", { track: "design", ownerRole: "qa" });
    await none.evidence(
      node.id,
      "ci_run",
      { conclusion: "success", pr: 7, changedPaths: [] },
      {
        commitSha: BUILD,
      },
    );
    await none.setting("dry_run", false);
    expect(
      await createScreenLocks({
        ...none.deps,
        screenshots: t.screenshots,
        png: pngCodec,
      }).lock(node.id),
    ).toEqual({ nodeId: node.id, step: "no_locked_screens" });
  });

  it("locks only design items in a state whose move reads a visual comparison: Finishing design and In QA review (D-550)", async () => {
    const { f, t, locks } = await setup();
    const states = Object.keys(f.deps.contracts.states);
    const item = await f.store.getNode(t.nodeId);
    expect(states.filter((state) => locks.locking({ ...item!, state })).sort()).toEqual(
      ["finishing_design", "in_qa_review"],
    );
    const code = await f.node("in_qa_review", { track: "code", ownerRole: "qa" });
    const waiting = await f.node("waiting_for_didi", {
      track: "design",
      ownerRole: "operator",
    });
    await f.node("in_design_exploration", { track: "design", ownerRole: "designer" });
    expect(await locks.pending()).toEqual([t.nodeId]);
    expect(await locks.lock(code.id)).toEqual({ nodeId: code.id, step: "not_locking" });
    expect(await locks.lock(waiting.id)).toEqual({
      nodeId: waiting.id,
      step: "not_locking",
    });
    expect(await locks.lock("no-such-item")).toEqual({
      nodeId: "no-such-item",
      step: "no_item",
    });

    // The approved item before it reaches Finishing design: nothing yet.
    const before = await setup({ review: false });
    before.t.putHead(before.t.approvedScreens());
    expect(await before.locks.lock(before.t.nodeId)).toMatchObject({
      step: "not_locking",
    });
    expect(before.t.screenshots.reads).toEqual([]);
  });

  it("locks an item in Finishing design, which the Designer's done report reads (D-550)", async () => {
    const { f, t, locks, guard } = await setup({ review: false });
    const node = await f.store.getNode(t.nodeId);
    await f.store.changeNodeState(t.nodeId, node!.version, {
      state: "finishing_design",
      substate: null,
      ownerRole: "designer",
      blockedReason: null,
      stateSince: f.clock.now(),
      updatedAt: f.clock.now(),
    });
    expect(await locks.pending()).toEqual([t.nodeId]);
    expect((await guard("approved_screens_locked_on_head")).pass).toBe(false);
    t.putHead(t.approvedScreens("screens"));
    expect(await locks.lock(t.nodeId)).toMatchObject({
      step: "recorded",
      outcome: "match",
    });
    expect(await guard("approved_screens_locked_on_head")).toMatchObject({
      pass: true,
      detail: `every approved screen renders as approved on head ${BUILD}`,
    });

    t.putHead(
      [
        { screen: HOME, at: "screens", raster: onePixel(t.approved(HOME)) },
        { screen: SETTINGS, at: "screens" },
      ],
      { sha: NEXT },
    );
    await f.evidence(
      t.nodeId,
      "ci_run",
      {
        conclusion: "success",
        pr: 7,
        changedPaths: ["screens/example-button/home.screen.tsx"],
      },
      { commitSha: NEXT },
    );
    expect(await locks.lock(t.nodeId)).toMatchObject({
      step: "recorded",
      outcome: "differs",
    });
    expect(await guard("approved_screens_locked_on_head")).toMatchObject({
      pass: false,
      detail: `approved screens changed on head ${NEXT}: ${HOME} (phone)`,
    });
  });

  it("keeps an item in Finishing design on the head Didi approved, where the lock already passes, until no option folder is left (D-550, O-184)", async () => {
    // Right after the pick the head is the capture commit, whose PR still carries both options.
    const { f, t, locks, guard } = await setup({ review: false, buildCi: false });
    const node = await f.store.getNode(t.nodeId);
    await f.store.changeNodeState(t.nodeId, node!.version, {
      state: "finishing_design",
      substate: null,
      ownerRole: "designer",
      blockedReason: null,
      stateSince: f.clock.now(),
      updatedAt: f.clock.now(),
    });
    t.putHead(t.approvedScreens(), { sha: HEAD });
    expect(await locks.lock(t.nodeId)).toMatchObject({
      step: "recorded",
      headSha: HEAD,
      outcome: "match",
    });
    expect((await guard("ci_green_on_head")).pass).toBe(true);
    expect((await guard("approved_screens_locked_on_head")).pass).toBe(true);
    const failed = (plan: { guardReport?: { name: string; pass: boolean }[] }) =>
      (plan.guardReport ?? []).filter((g) => !g.pass).map((g) => g.name);
    const early = (await reconcile(f.deps)).advances.filter(
      (a) => a.nodeId === t.nodeId,
    );
    expect(early).toMatchObject([{ toState: "in_qa_review", outcome: "rejected" }]);
    expect(failed(early[0]!)).toEqual(["option_folders_removed"]);
    expect((await f.store.getNode(t.nodeId))?.state).toBe("finishing_design");

    // The Designer's finished head: the approved screens moved under screens/, no option folder.
    f.advanceMinutes(1);
    t.putHead(t.approvedScreens("screens"), { sha: NEXT });
    await f.evidence(
      t.nodeId,
      "ci_run",
      {
        conclusion: "success",
        pr: 7,
        changedPaths: ["components/example-button/ExampleButton.tsx"],
      },
      { commitSha: NEXT },
    );
    expect(await locks.lock(t.nodeId)).toMatchObject({
      step: "recorded",
      outcome: "match",
    });
    const finished = (await reconcile(f.deps)).advances.filter(
      (a) => a.nodeId === t.nodeId,
    );
    expect(finished).toMatchObject([{ toState: "in_qa_review", outcome: "due" }]);
  });

  it("writes nothing more on the same head, and records again on a new head", async () => {
    const { f, t, locks, rows } = await setup();
    t.putHead(t.approvedScreens());
    expect(await locks.lock(t.nodeId)).toMatchObject({ step: "recorded" });
    expect(await locks.lock(t.nodeId)).toEqual({
      nodeId: t.nodeId,
      step: "already_recorded",
    });
    expect(await rows()).toHaveLength(1);
    expect(t.screenshots.reads).toEqual([`${REPO}@${BUILD}:screens`]);

    f.advanceMinutes(5);
    await t.capture.ciAt(NEXT, [], ["components/example-button/ExampleButton.tsx"]);
    t.putHead(
      [{ screen: HOME, raster: onePixel(t.approved(HOME)) }, { screen: SETTINGS }],
      {
        sha: NEXT,
      },
    );
    expect(await locks.due(t.nodeId)).toBe(true);
    expect(await locks.lock(t.nodeId)).toMatchObject({
      step: "recorded",
      headSha: NEXT,
      outcome: "differs",
    });
    const recorded = await rows();
    expect(recorded.map((e) => [e.commitSha, e.ref])).toEqual([
      [BUILD, screenLockRef(BUILD)],
      [NEXT, screenLockRef(NEXT)],
    ]);
  });

  it("writes nothing and reads no bundle under the kill switch or in dry run", async () => {
    for (const [key, step] of [
      ["kill_switch", "kill_switch"],
      ["dry_run", "dry_run"],
    ] as const) {
      const { f, t, locks, rows } = await setup();
      t.putHead(t.approvedScreens());
      await f.setting(key, true);
      expect(await locks.due(t.nodeId)).toBe(false);
      expect(await locks.lock(t.nodeId)).toEqual({ nodeId: t.nodeId, step });
      expect(t.screenshots.reads).toEqual([]);
      expect(await rows()).toEqual([]);
    }
  });

  it("sees what the comment on the pull request shows, with the same step and record as lock, which reads no more than before (ADR 0121)", async () => {
    const head = solidRaster(375, 900, [250, 250, 250, 255]);
    const put = (t: LockSetup) =>
      t.putHead([
        { screen: HOME, raster: head },
        { screen: SETTINGS, at: { name: "b", path: OTHER_PATH } },
      ]);
    const locked = await setup();
    put(locked.t);
    const step = await locked.locks.lock(locked.t.nodeId);
    expect(step).toMatchObject({ step: "recorded", outcome: "differs" });
    // Another size and a missing render need no approved image for the record.
    expect(locked.t.screenshots.reads).toEqual([`${REPO}@${BUILD}:screens`]);

    const seeing = await setup();
    put(seeing.t);
    const seen = await seeing.locks.see(seeing.t.nodeId);
    expect(seen.step).toEqual(step);
    expect((await seeing.rows())[0]!.payload).toEqual(
      (await locked.rows())[0]!.payload,
    );
    // The approved images come from the capture commit's bundle, read once.
    expect(seeing.t.screenshots.reads).toEqual([
      `${REPO}@${BUILD}:screens`,
      `${REPO}@${HEAD}:screens`,
    ]);
    expect([seen.sight?.headSha, seen.sight?.repo]).toEqual([BUILD, REPO]);
    expect(sightOf(seen.sight?.screens)).toEqual([
      {
        screen: HOME,
        render: "phone",
        difference: "size_differs",
        changedArea: null,
        head: pixelsOf(head),
        approved: pixelsOf(seeing.t.approved(HOME)),
      },
      {
        screen: SETTINGS,
        render: "phone",
        difference: "not_rendered",
        changedArea: null,
        head: null,
        approved: pixelsOf(seeing.t.approved(SETTINGS)),
      },
    ]);

    // Other pixels: both images and the area; a match keeps no image.
    const pixels = await setup();
    const changed = onePixel(pixels.t.approved(HOME));
    pixels.t.putHead([{ screen: HOME, raster: changed }, { screen: SETTINGS }]);
    expect(sightOf((await pixels.locks.see(pixels.t.nodeId)).sight?.screens)).toEqual([
      {
        screen: HOME,
        render: "phone",
        difference: "pixels_differ",
        changedArea: { x: 200, y: 300, width: 1, height: 1 },
        head: pixelsOf(changed),
        approved: pixelsOf(pixels.t.approved(HOME)),
      },
      {
        screen: SETTINGS,
        render: "phone",
        difference: null,
        changedArea: null,
        head: null,
        approved: null,
      },
    ]);

    // The approved bundle no longer readable: no approved image, the same record.
    const gone = await setup();
    gone.t.screenshots.put(REPO, HEAD, "screens", { manifest: {}, files: new Map() });
    put(gone.t);
    const goneSeen = await gone.locks.see(gone.t.nodeId);
    expect(goneSeen.step).toEqual(step);
    expect(goneSeen.sight?.screens.map((s) => [s.difference, s.approved])).toEqual([
      ["size_differs", null],
      ["not_rendered", null],
    ]);

    // A refusal: the head and the repository, no screens; a wait: nothing seen.
    const refused = await setup();
    expect(await refused.locks.see(refused.t.nodeId)).toEqual({
      step: { nodeId: refused.t.nodeId, step: "bundle_missing" },
      sight: null,
    });
    refused.t.putHead(refused.t.approvedScreens(), { renderer: null });
    expect(await refused.locks.see(refused.t.nodeId)).toEqual({
      step: {
        nodeId: refused.t.nodeId,
        step: "refused",
        reason: "renderer_unknown",
        text: LOCK_REFUSAL_TEXT.renderer_unknown,
      },
      sight: { headSha: BUILD, repo: REPO, screens: [] },
    });
  });

  it("never quotes a path, a file, a URL or an id in a refusal or a finding", () => {
    for (const text of [
      ...Object.values(LOCK_REFUSAL_TEXT),
      ...Object.values(LOCK_FINDING_TEXT),
    ]) {
      expect(text).not.toMatch(/\/|\.png|https?:|[0-9a-f]{40}/);
    }
  });
});

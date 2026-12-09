// Unit seam: option capture (N-70 point (3), O-88) on the memory store with the real contracts
// and guards, a fake screenshot port, the fixture's clock and ids, and synthetic PNGs. Covers the
// happy path (one `screenshot` per option of the item's feature and one `visual_approval`
// request for Didi), proven by running the readers on what was recorded: the approval form's
// options, the Council's visual call question and images, the `options_attached` guard and QA's
// visual comparison plan after Didi approves. Then repeats and supersedes, the switches, the
// D-279 refusal, other features' folders, a bad manifest, and the bounds on the option count.
// O-89: which refusals count one failure once per head and send the item back with the
// refusal's fixed text, and the CI run link on the request, on a public repository too (D-348,
// O-108). ADR 0120 slice 3: option screens from the `screens` bundle, one row per option, screen
// and render with the fingerprint the runner computes from the decoded PNG; exactly 2 options; a
// bad manifest, a missing, changed or undecodable PNG and a size that differs refuse; D-279; and
// the option pages exactly as before when the head has none of the item's option screens.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { encodePng, pngCodec } from "../src/adapters/screenshots/png.ts";
import {
  createFakeRepoFolders,
  FAKE_WORKFLOW_RUN_ID,
} from "../src/adapters/screenshots/fake.ts";
import { approvalDecision, approvalFormEnums } from "../src/core/approvals.ts";
import { visualApprovalTopic } from "../src/core/guards/design.ts";
import { GUARDS } from "../src/core/guards/index.ts";
import { createLibrary } from "../src/core/library.ts";
import { createBuilderRuns } from "../src/core/builder-runs.ts";
import { captureRefusalKey } from "../src/core/failures.ts";
import {
  CAPTURE_REFUSAL_TEXT,
  ciRunLink,
  createCaptureReads,
  createOptionCaptures,
  type CaptureReadOps,
  DESIGNER_REFUSALS,
  featuresOf,
  MAX_CAPTURED_OPTIONS,
  optionScreenshotRef,
  SCREEN_OPTIONS,
  visualApprovalQuestion,
} from "../src/core/option-capture.ts";
import { rasterFingerprint } from "../src/core/screenshot-manifest.ts";
import { SCREENSHOT_PIPELINE_REASON } from "../src/core/screenshot-pipeline.ts";
import { visualCallImages, visualCallRequest } from "../src/core/visual-call.ts";
import {
  approvedOptionRecord,
  createVisualComparisons,
  readOptionScreenshot,
} from "../src/core/visual-comparison.ts";
import { createReconcileFixture, HEAD, REPO } from "./reconcile-fixture.ts";
import {
  FEATURE,
  SCREEN_FEATURE,
  SCREENS_RENDERER,
  setupCapture,
} from "./option-capture-fixture.ts";
import {
  buttonRaster,
  OPTION_PATH,
  OPTION_TREE,
  SPEC,
  SPEC_PATH,
} from "./visual-fixture.ts";

const NEXT = "d".repeat(40);
const BUILD = "e".repeat(40);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function setup(options: Parameters<typeof setupCapture>[1] = {}) {
  const f = await createReconcileFixture();
  await f.setting("dry_run", false);
  const c = await setupCapture(f, options);
  const captures = createOptionCaptures({
    ...f.deps,
    screenshots: c.screenshots,
    png: pngCodec,
  });
  const gates = () =>
    f.store.listGateRequests(f.projectId, visualApprovalTopic(c.nodeId));
  const shots = () => f.store.listEvidence({ nodeId: c.nodeId, kind: "screenshot" });
  return { f, c, captures, gates, shots };
}

describe("featuresOf (unit)", () => {
  it("names the feature folder of each option folder a PR changes, once", () => {
    expect(
      featuresOf([
        `${FEATURE}/options/a/index.html`,
        `${FEATURE}/options/b/style.css`,
        "design/web/other/options/x/index.html",
        `${FEATURE}/spec.md`,
        "components/example-button/ExampleButton.tsx",
      ]),
    ).toEqual([FEATURE, "design/web/other"]);
    expect(featuresOf(["src/app.ts"])).toEqual([]);
  });
});

describe("option capture (unit: memory store, fake screenshot port, O-88)", () => {
  it("records one screenshot per option and opens one visual-approval request for Didi", async () => {
    const { f, c, captures, gates, shots } = await setup();
    const step = await captures.capture(c.nodeId);
    expect(step).toMatchObject({
      step: "opened",
      supersededId: null,
      headSha: HEAD,
      options: ["a", "b"],
      designerRunId: c.designerRun.id,
    });

    const recorded = await shots();
    expect(recorded.map((e) => [e.commitSha, e.recordedBy, e.runId])).toEqual([
      [HEAD, "runner", c.designerRun.id],
      [HEAD, "runner", c.designerRun.id],
    ]);
    expect(recorded.map((e) => readOptionScreenshot(e.payload))).toEqual([
      expect.objectContaining({
        source: "option",
        option: "a",
        path: OPTION_PATH,
        sha256: sha256(c.pages.get("a") as Uint8Array),
        width: 300,
        height: 200,
        regions: [expect.objectContaining({ component: "example-button" })],
      }),
      expect.objectContaining({ option: "b", path: `${FEATURE}/options/b` }),
    ]);

    const [gate] = await gates();
    expect(gate).toMatchObject({
      kind: "visual_approval",
      owner: "didi",
      blocking: true,
      status: "open",
      nodeId: c.nodeId,
      topicKey: visualApprovalTopic(c.nodeId),
      payload: {
        question: visualApprovalQuestion(
          `https://github.com/${REPO}/actions/runs/${FAKE_WORKFLOW_RUN_ID}`,
        ),
        options: ["a", "b"],
        captureCommitSha: HEAD,
      },
    });
    // The approval form's Options field shows exactly these (D-254).
    expect(approvalFormEnums(gate!)).toEqual({ options: ["a", "b"] });
    // The move into Waiting for Didi now finds its evidence.
    const node = (await f.store.getNode(c.nodeId))!;
    expect(
      (await GUARDS.options_attached!({ node, store: f.store } as never)).pass,
    ).toBe(true);
    // Only the item's own bundles were read, at its head: no option screens, so the pages.
    expect(c.screenshots.reads).toEqual([
      `${REPO}@${HEAD}:screens`,
      `${REPO}@${HEAD}:options`,
    ]);
  });

  it("records what the Council's visual call reads: its question and one checked image per option", async () => {
    const { f, c, captures, gates } = await setup();
    await captures.capture(c.nodeId);
    const [gate] = await gates();
    const question = visualCallRequest(gate!);
    expect(question).toMatchObject({
      kind: "visual_call",
      nodeId: c.nodeId,
      gateRequestId: gate!.id,
      options: ["a", "b"],
    });
    const images = await visualCallImages(f.store, c.screenshots, question!);
    expect(images).toEqual({
      images: [
        { label: "Image 1: option a", png: new Uint8Array(c.pages.get("a")!) },
        { label: "Image 2: option b", png: new Uint8Array(c.pages.get("b")!) },
      ],
    });
  });

  it("records what QA's visual comparison reads: after Didi approves option a, the plan at the build head is ready", async () => {
    const { f, c, captures, gates } = await setup();
    await captures.capture(c.nodeId);
    const [gate] = await gates();
    // Didi approves option a on the page (D-254), recorded as the approval step records it.
    await createLibrary(f.deps).answerGateRequest(
      gate!.id,
      approvalDecision(gate!, {
        choice: "approve",
        words: null,
        approvers: ["anonymous"],
        options: ["a"],
      }),
    );
    expect(await approvedOptionRecord(f.store, c.nodeId)).toEqual({
      name: "a",
      path: OPTION_PATH,
      commitSha: HEAD,
    });

    // The build head: the spec, the component, and CI's gallery and head-options bundles.
    await c.ciAt(
      BUILD,
      ["a"],
      [SPEC_PATH, "components/example-button/ExampleButton.tsx"],
    );
    await f.evidence(c.nodeId, "spec_paths", {
      paths: [SPEC_PATH],
      components: ["example-button"],
      commits: [{ sha: BUILD, author: "foreman-designer[bot]" }],
      newFeatures: [],
      newFlows: [],
    });
    const built = encodePng(buttonRaster());
    const spec = new TextEncoder().encode(SPEC);
    c.screenshots.put(REPO, BUILD, "gallery", {
      manifest: {
        foremanScreenshots: 1,
        kind: "gallery",
        commit: BUILD,
        shots: [
          {
            component: "example-button",
            variant: "Primary",
            file: "gallery/example-button--primary.png",
            sha256: sha256(built),
            width: 120,
            height: 60,
            specPath: SPEC_PATH,
          },
        ],
        specs: [{ path: SPEC_PATH, file: "specs/spec.md", sha256: sha256(spec) }],
      },
      files: new Map<string, Uint8Array>([
        ["gallery/example-button--primary.png", built],
        ["specs/spec.md", spec],
      ]),
    });
    const page = c.pages.get("a") as Uint8Array;
    c.screenshots.put(REPO, BUILD, "head-options", {
      manifest: {
        foremanScreenshots: 1,
        kind: "head-options",
        commit: BUILD,
        options: [
          {
            option: "a",
            path: OPTION_PATH,
            file: "pages/a.png",
            sha256: sha256(page),
            width: 300,
            height: 200,
            regions: [
              {
                component: "example-button",
                variant: null,
                x: 30,
                y: 40,
                width: 100,
                height: 50,
              },
            ],
          },
        ],
      },
      files: new Map<string, Uint8Array>([["pages/a.png", page]]),
    });
    const repoFolders = createFakeRepoFolders();
    repoFolders.put(REPO, HEAD, OPTION_PATH, OPTION_TREE);
    repoFolders.put(REPO, BUILD, OPTION_PATH, OPTION_TREE);
    const plan = await createVisualComparisons({
      ...f.deps,
      screenshots: c.screenshots,
      repoFolders,
      png: pngCodec,
    }).plan(c.nodeId, BUILD);
    expect(plan).toMatchObject({
      ready: true,
      headSha: BUILD,
      option: { name: "a", commitSha: HEAD },
      pairs: [{ component: "example-button", variant: "Primary", located: true }],
    });
  });

  it("opens nothing new for the same head, whatever the request's status", async () => {
    const { f, c, captures, gates, shots } = await setup();
    const first = await captures.capture(c.nodeId);
    expect(await captures.capture(c.nodeId)).toEqual({
      nodeId: c.nodeId,
      step: "already_captured",
      gateRequestId: (first as { gateRequestId: string }).gateRequestId,
      open: true,
      designerRunId: c.designerRun.id,
    });
    // Didi asked for changes: the answered request is not asked again on the same head.
    const [gate] = await gates();
    await createLibrary(f.deps).answerGateRequest(
      gate!.id,
      approvalDecision(gate!, {
        choice: "changes_requested",
        words: "Make b's button larger.",
        approvers: ["anonymous"],
        options: ["b"],
      }),
    );
    expect(await captures.capture(c.nodeId)).toMatchObject({
      step: "already_captured",
      open: false,
    });
    expect(await gates()).toHaveLength(1);
    expect(await shots()).toHaveLength(2);
    expect(c.screenshots.reads).toEqual([
      `${REPO}@${HEAD}:screens`,
      `${REPO}@${HEAD}:options`,
    ]);
  });

  it("supersedes the older open request when a newer head is captured", async () => {
    const { f, c, captures, gates, shots } = await setup();
    const first = (await captures.capture(c.nodeId)) as { gateRequestId: string };
    f.advanceMinutes(5);
    await c.ciAt(NEXT, ["a", "b", "c"]);
    c.putOptions(["a", "b", "c"], { sha: NEXT, other: false });
    const second = await captures.capture(c.nodeId);
    expect(second).toMatchObject({
      step: "opened",
      supersededId: first.gateRequestId,
      headSha: NEXT,
      options: ["a", "b", "c"],
    });
    const all = await gates();
    expect(all.map((g) => g.status)).toEqual(["superseded", "open"]);
    expect(all[0]!.supersededBy).toBe(all[1]!.id);
    // Append-only: the older screenshots stay; the readers take the latest per option.
    expect((await shots()).map((e) => e.commitSha)).toEqual([
      HEAD,
      HEAD,
      NEXT,
      NEXT,
      NEXT,
    ]);
    expect(
      await f.store.findOpenGateRequest(f.projectId, visualApprovalTopic(c.nodeId)),
    ).toMatchObject({ payload: { captureCommitSha: NEXT } });
  });

  it("writes nothing and reads no bundle under the kill switch or in dry run", async () => {
    for (const [key, value, step] of [
      ["kill_switch", true, "kill_switch"],
      ["dry_run", true, "dry_run"],
    ] as const) {
      const { f, c, captures, gates, shots } = await setup();
      await f.setting(key, value);
      expect(await captures.capture(c.nodeId)).toEqual({ nodeId: c.nodeId, step });
      expect(await gates()).toEqual([]);
      expect(await shots()).toEqual([]);
      expect(c.screenshots.reads).toEqual([]);
    }
  });

  it("refuses a PR that changes the screenshot pipeline before reading its bundle (D-279)", async () => {
    const { c, captures, gates, shots } = await setup();
    await c.ciAt(HEAD, ["a", "b"], ["scripts/render-screenshots.ts"]);
    const step = await captures.capture(c.nodeId);
    expect(step).toEqual({
      nodeId: c.nodeId,
      step: "refused",
      reason: "screenshot_pipeline_changed",
      text: SCREENSHOT_PIPELINE_REASON,
      failureCount: { counted: true, failures: 1 },
    });
    expect(c.screenshots.reads).toEqual([]);
    expect(await gates()).toEqual([]);
    expect(await shots()).toEqual([]);
  });

  it("refuses when the head's changed paths are not recorded", async () => {
    const { f, c, captures } = await setup();
    await f.evidence(
      c.nodeId,
      "ci_run",
      { conclusion: "success", pr: 7 },
      {
        commitSha: HEAD,
      },
    );
    expect(await captures.capture(c.nodeId)).toMatchObject({
      step: "refused",
      reason: "changed_paths_unknown",
    });
    expect(c.screenshots.reads).toEqual([]);
  });

  it("ignores another feature's option folder in the bundle", async () => {
    const { c, captures, shots } = await setup();
    expect(await captures.capture(c.nodeId)).toMatchObject({ options: ["a", "b"] });
    expect((await shots()).map((e) => readOptionScreenshot(e.payload)?.path)).toEqual([
      `${FEATURE}/options/a`,
      `${FEATURE}/options/b`,
    ]);
  });

  it("refuses a PR that changes the options of more than one feature, or of none", async () => {
    const { c, captures } = await setup();
    await c.ciAt(
      HEAD,
      ["a", "b"],
      ["design/gallery/other-feature/options/c/index.html"],
    );
    expect(await captures.capture(c.nodeId)).toEqual({
      nodeId: c.nodeId,
      step: "refused",
      reason: "more_than_one_feature",
      text: CAPTURE_REFUSAL_TEXT.more_than_one_feature,
      failureCount: { counted: true, failures: 1 },
    });
    await c.ciAt(HEAD, [], ["components/x/X.tsx"]);
    // The same head: counted once already (O-89).
    expect(await captures.capture(c.nodeId)).toMatchObject({
      reason: "no_option_folders",
      failureCount: { counted: "already_counted", failures: 1 },
    });
    expect(c.screenshots.reads).toEqual([]);
  });

  it("refuses a bad manifest and a file that does not match it, with fixed text", async () => {
    const { c, captures, gates } = await setup();
    c.screenshots.put(REPO, HEAD, "options", {
      manifest: { foremanScreenshots: 1, kind: "options", commit: NEXT, options: [] },
      files: new Map(),
    });
    expect(await captures.capture(c.nodeId)).toEqual({
      nodeId: c.nodeId,
      step: "refused",
      reason: "bundle_invalid",
      text: CAPTURE_REFUSAL_TEXT.bundle_invalid,
    });
    c.putOptions(["a", "b"]);
    const bundle = await c.screenshots.read(REPO, HEAD, "options");
    c.screenshots.put(REPO, HEAD, "options", {
      manifest: bundle!.manifest,
      files: new Map([[`pages/${FEATURE}/options/a.png`, new Uint8Array([1, 2, 3])]]),
    });
    expect(await captures.capture(c.nodeId)).toMatchObject({
      reason: "option_file_changed",
    });
    expect(await gates()).toEqual([]);
  });

  it("refuses one option, and more than the visual call can show", async () => {
    const one = await setup({ names: ["a"] });
    expect(await one.captures.capture(one.c.nodeId)).toEqual({
      nodeId: one.c.nodeId,
      step: "refused",
      reason: "too_few_options",
      text: CAPTURE_REFUSAL_TEXT.too_few_options,
      failureCount: { counted: true, failures: 1 },
    });
    expect(await one.gates()).toEqual([]);

    const names = Array.from({ length: MAX_CAPTURED_OPTIONS + 1 }, (_, i) => `o${i}`);
    const many = await setup({ names });
    expect(await many.captures.capture(many.c.nodeId)).toMatchObject({
      reason: "too_many_options",
    });
    expect(await many.shots()).toEqual([]);

    const max = await setup({ names: names.slice(0, MAX_CAPTURED_OPTIONS) });
    expect(await max.captures.capture(max.c.nodeId)).toMatchObject({
      step: "opened",
      options: names.slice(0, MAX_CAPTURED_OPTIONS),
    });
  });

  it("never quotes a path, a file or an id in a refusal", () => {
    for (const text of Object.values(CAPTURE_REFUSAL_TEXT)) {
      expect(text).not.toMatch(/design\/|\.png|[0-9a-f]{8}-|https?:|github\.com/);
    }
  });

  it("waits for the Designer's report, the PR head and CI's bundle, writing nothing", async () => {
    const running = await setup({ designerRun: { endedAt: null, outcome: null } });
    expect(await running.captures.capture(running.c.nodeId)).toMatchObject({
      step: "designer_running",
    });
    const failed = await setup({ designerRun: { outcome: "fail" } });
    expect(await failed.captures.capture(failed.c.nodeId)).toMatchObject({
      step: "no_designer_report",
    });
    const early = await setup({ bundle: false });
    expect(await early.captures.capture(early.c.nodeId)).toMatchObject({
      step: "bundle_missing",
    });
    expect(await early.gates()).toEqual([]);
    // The port refuses until the runner App exists (D-178): a fixed refusal, nothing written.
    // The first bundle capture reads is the screens bundle, so that read names the refusal.
    const refusing = await setup();
    const port = {
      read: async () => {
        throw new Error("not built");
      },
    };
    expect(
      await createOptionCaptures({
        ...refusing.f.deps,
        screenshots: port,
        png: pngCodec,
      }).capture(refusing.c.nodeId),
    ).toEqual({
      nodeId: refusing.c.nodeId,
      step: "refused",
      reason: "screens_bundle_unreadable",
      text: CAPTURE_REFUSAL_TEXT.screens_bundle_unreadable,
    });
    expect(await refusing.shots()).toEqual([]);
    expect(await refusing.gates()).toEqual([]);
  });

  it("captures only design items in exploration, and lists them as pending", async () => {
    const { f, c, captures } = await setup();
    const code = await f.node("in_development");
    const waiting = await f.node("waiting_for_didi", { track: "design" });
    expect(await captures.pending()).toEqual([c.nodeId]);
    expect(await captures.capture(code.id)).toMatchObject({ step: "not_exploring" });
    expect(await captures.capture(waiting.id)).toMatchObject({ step: "not_exploring" });
  });
});

/** The file of one option screen's `phone` render in the fixture's `screens` bundle. */
const screenFile = (option: string, screen: string) =>
  `${FEATURE}/options/${option}/screens/${screen}/phone.png`;

/** A `screens` manifest entry, as the tests change it. */
interface ScreenEntry {
  screen: string;
  option: { name: string; path: string } | null;
  file: string;
  sha256: string;
  width: number;
  height: number;
}

/** The `screens` bundle at the head, read back to change and put again; the read is forgotten. */
async function screensBundle(t: Awaited<ReturnType<typeof setup>>) {
  const bundle = await t.c.screenshots.read(REPO, HEAD, "screens");
  const manifest = bundle!.manifest as { screens: ScreenEntry[] };
  const files = new Map<string, Uint8Array>();
  for (const s of manifest.screens) files.set(s.file, (await bundle!.file(s.file))!);
  t.c.screenshots.reads.length = 0;
  const entry = (option: string, screen: string) =>
    manifest.screens.find(
      (s) => s.option?.name === option && s.screen === `${SCREEN_FEATURE}/${screen}`,
    )!;
  const put = (workflowRunId?: number) =>
    t.c.screenshots.put(REPO, HEAD, "screens", {
      manifest,
      files,
      ...(workflowRunId === undefined ? {} : { workflowRunId }),
    });
  return { manifest, files, entry, put };
}

describe("option capture of option screens (unit: memory store, fake screenshot port, ADR 0120 slice 3)", () => {
  it("records one screenshot per option, screen and render with its fingerprint, and opens one request listing the 2 options", async () => {
    // The head also has an options bundle with pages of a and b: the screens are what is captured.
    const { f, c, captures, gates, shots } = await setup();
    c.putScreens(["a", "b"]);
    expect(await captures.capture(c.nodeId)).toMatchObject({
      step: "opened",
      supersededId: null,
      headSha: HEAD,
      options: ["a", "b"],
      designerRunId: c.designerRun.id,
    });

    const recorded = await shots();
    expect(recorded.map((e) => [e.commitSha, e.recordedBy, e.runId])).toEqual(
      Array.from({ length: 3 }, () => [HEAD, "runner", c.designerRun.id]),
    );
    expect(recorded.map((e) => ({ ref: e.ref, payload: e.payload }))).toEqual(
      [
        ["a", "home"],
        ["a", "settings"],
        ["b", "home"],
      ].map(([option, screen]) => {
        const file = screenFile(option!, screen!);
        const raster = c.screenRasters.get(file)!;
        return {
          ref: `runner:option_screenshot:${HEAD}:${option}:${SCREEN_FEATURE}/${screen}:phone`,
          payload: {
            source: "option",
            option,
            path: `${FEATURE}/options/${option}`,
            file,
            sha256: sha256(encodePng(raster)),
            width: raster.width,
            height: raster.height,
            regions: [],
            screen: `${SCREEN_FEATURE}/${screen}`,
            render: "phone",
            fingerprint: rasterFingerprint(raster),
            renderer: SCREENS_RENDERER,
          },
        };
      }),
    );
    // Today's readers take each row as its option's screenshot.
    expect(recorded.map((e) => readOptionScreenshot(e.payload)?.option)).toEqual([
      "a",
      "a",
      "b",
    ]);

    const [gate] = await gates();
    expect(gate).toMatchObject({
      kind: "visual_approval",
      owner: "didi",
      blocking: true,
      status: "open",
      topicKey: visualApprovalTopic(c.nodeId),
      payload: {
        question: visualApprovalQuestion(
          `https://github.com/${REPO}/actions/runs/${FAKE_WORKFLOW_RUN_ID}`,
        ),
        options: ["a", "b"],
        captureCommitSha: HEAD,
      },
    });
    expect(approvalFormEnums(gate!)).toEqual({ options: ["a", "b"] });
    const node = (await f.store.getNode(c.nodeId))!;
    expect(
      (await GUARDS.options_attached!({ node, store: f.store } as never)).pass,
    ).toBe(true);
    // Only the screens bundle was read: the options bundle is not needed.
    expect(c.screenshots.reads).toEqual([`${REPO}@${HEAD}:screens`]);
    // The head counts as captured, and a repeat writes nothing more.
    expect(await createCaptureReads(f.contracts).due(f.store, c.nodeId)).toEqual({
      due: false,
      reason: "already_captured",
    });
    expect(await captures.capture(c.nodeId)).toMatchObject({
      step: "already_captured",
    });
    expect(await shots()).toHaveLength(3);

    // Didi approves option a: its folder and capture commit are what the next step reads.
    await createLibrary(f.deps).answerGateRequest(
      gate!.id,
      approvalDecision(gate!, {
        choice: "approve",
        words: null,
        approvers: ["anonymous"],
        options: ["a"],
      }),
    );
    expect(await approvedOptionRecord(f.store, c.nodeId)).toEqual({
      name: "a",
      path: OPTION_PATH,
      commitSha: HEAD,
    });
  });

  it("computes each fingerprint itself from the pixels its PNG reader decodes, and takes none from the bundle", async () => {
    const t = await setup();
    t.c.putScreens(["a", "b"]);
    const decoded: string[] = [];
    const png = {
      decode: (bytes: Uint8Array) => {
        decoded.push(sha256(bytes));
        return pngCodec.decode(bytes);
      },
    };
    const captures = createOptionCaptures({
      ...t.f.deps,
      screenshots: t.c.screenshots,
      png,
    });
    expect((await captures.capture(t.c.nodeId)).step).toBe("opened");
    const recorded = (await t.shots()).map(
      (e) => e.payload as { file: string; sha256: string; fingerprint: string },
    );
    // One decode per kept render; none for the screen under screens/ or another feature's.
    expect(decoded).toEqual(recorded.map((p) => p.sha256));
    for (const p of recorded) {
      expect(p.fingerprint).toBe(rasterFingerprint(t.c.screenRasters.get(p.file)!));
      expect(p.fingerprint).not.toBe(p.sha256);
    }
    // A manifest that offers fingerprints is not one the strict reader takes.
    const offered = await setup();
    offered.c.putScreens(["a", "b"]);
    const bundle = await screensBundle(offered);
    bundle.manifest.screens = bundle.manifest.screens.map((s) => ({
      ...s,
      fingerprint: "0".repeat(64),
    }));
    bundle.put();
    expect(await offered.captures.capture(offered.c.nodeId)).toMatchObject({
      reason: "screens_bundle_invalid",
    });
    expect(await offered.shots()).toEqual([]);
  });

  it(`refuses option screens in other than ${SCREEN_OPTIONS} options as the Designer's, counting one failure and recording nothing`, async () => {
    // One option with screens (b has only its page), and three.
    for (const names of [["a"], ["a", "b", "d"]]) {
      const t = await setup();
      t.c.putScreens(names);
      expect(await t.captures.capture(t.c.nodeId), names.join()).toEqual({
        nodeId: t.c.nodeId,
        step: "refused",
        reason: "screen_options_not_two",
        text: CAPTURE_REFUSAL_TEXT.screen_options_not_two,
        failureCount: { counted: true, failures: 1 },
      });
      expect(await t.shots()).toEqual([]);
      expect(await t.gates()).toEqual([]);
      expect(t.c.screenshots.reads).toEqual([`${REPO}@${HEAD}:screens`]);
    }
  });

  it("refuses a screens manifest that fails the strict reader, reading no options bundle and counting nothing", async () => {
    for (const manifest of [
      { foremanScreenshots: 1, kind: "screens", commit: HEAD, screens: [] },
      { foremanScreenshots: 2, kind: "screens", commit: NEXT, screens: [] },
      "not a manifest",
      null,
    ]) {
      const t = await setup();
      t.c.screenshots.put(REPO, HEAD, "screens", { manifest, files: new Map() });
      expect(await t.captures.capture(t.c.nodeId)).toEqual({
        nodeId: t.c.nodeId,
        step: "refused",
        reason: "screens_bundle_invalid",
        text: CAPTURE_REFUSAL_TEXT.screens_bundle_invalid,
      });
      expect(t.c.screenshots.reads).toEqual([`${REPO}@${HEAD}:screens`]);
      expect(await t.shots()).toEqual([]);
      expect(await t.gates()).toEqual([]);
      expect(await t.f.store.getCounter(t.c.nodeId, "failure")).toBe(0);
    }
  });

  it("refuses a screen PNG that is missing, does not match its SHA-256 or does not decode", async () => {
    /** The same size with one pixel changed, so only the SHA-256 tells it apart. */
    const onePixel = (t: Awaited<ReturnType<typeof setup>>, file: string) => {
      const raster = t.c.screenRasters.get(file)!;
      const data = new Uint8Array(raster.data);
      data[0] = 255 - data[0]!;
      return encodePng({ ...raster, data });
    };
    const cases: [
      string,
      (
        b: Awaited<ReturnType<typeof screensBundle>>,
        t: Awaited<ReturnType<typeof setup>>,
      ) => void,
    ][] = [
      ["missing", (b) => b.files.delete(screenFile("b", "home"))],
      [
        "changed",
        (b, t) =>
          b.files.set(
            screenFile("a", "settings"),
            onePixel(t, screenFile("a", "settings")),
          ),
      ],
      [
        "not a PNG",
        (b) => {
          const bytes = new Uint8Array([1, 2, 3]);
          b.files.set(screenFile("a", "home"), bytes);
          b.entry("a", "home").sha256 = sha256(bytes);
        },
      ],
    ];
    for (const [name, change] of cases) {
      const t = await setup();
      t.c.putScreens(["a", "b"]);
      const bundle = await screensBundle(t);
      change(bundle, t);
      bundle.put();
      expect(await t.captures.capture(t.c.nodeId), name).toEqual({
        nodeId: t.c.nodeId,
        step: "refused",
        reason: "screen_file_changed",
        text: CAPTURE_REFUSAL_TEXT.screen_file_changed,
      });
      expect(await t.shots(), name).toEqual([]);
      expect(await t.gates(), name).toEqual([]);
      expect(await t.f.store.getCounter(t.c.nodeId, "failure"), name).toBe(0);
    }
  });

  it("refuses a screen PNG that matches its SHA-256 but decodes to another size than the manifest's", async () => {
    for (const side of ["width", "height"] as const) {
      const t = await setup();
      t.c.putScreens(["a", "b"]);
      const bundle = await screensBundle(t);
      bundle.entry("b", "home")[side] += 1;
      bundle.put();
      expect(await t.captures.capture(t.c.nodeId), side).toMatchObject({
        step: "refused",
        reason: "screen_file_changed",
      });
      expect(await t.shots(), side).toEqual([]);
      expect(await t.gates(), side).toEqual([]);
    }
  });

  it("refuses option screens from a PR that changes the screenshot pipeline before reading any bundle (D-279)", async () => {
    for (const path of ["scripts/render-screenshots.ts", "gallery/shot-mode.ts"]) {
      const t = await setup();
      t.c.putScreens(["a", "b"]);
      await t.c.ciAt(HEAD, ["a", "b"], [path]);
      expect(await t.captures.capture(t.c.nodeId), path).toEqual({
        nodeId: t.c.nodeId,
        step: "refused",
        reason: "screenshot_pipeline_changed",
        text: SCREENSHOT_PIPELINE_REASON,
        failureCount: { counted: true, failures: 1 },
      });
      expect(t.c.screenshots.reads, path).toEqual([]);
      expect(await t.shots(), path).toEqual([]);
      expect(await t.gates(), path).toEqual([]);
    }
  });

  it("captures the option pages exactly as before with no screens bundle, or one with none of the item's option screens", async () => {
    const cases: [string, (t: Awaited<ReturnType<typeof setup>>) => void][] = [
      ["no screens bundle", () => undefined],
      ["only screens under screens/", (t) => t.c.putScreens([], { other: false })],
      ["only another feature's option screens", (t) => t.c.putScreens([])],
    ];
    for (const [name, arrange] of cases) {
      const t = await setup();
      arrange(t);
      expect(await t.captures.capture(t.c.nodeId), name).toMatchObject({
        step: "opened",
        options: ["a", "b"],
      });
      const recorded = await t.shots();
      expect(
        recorded.map((e) => e.ref),
        name,
      ).toEqual([optionScreenshotRef(HEAD, "a"), optionScreenshotRef(HEAD, "b")]);
      expect(
        recorded.map((e) => e.payload),
        name,
      ).toEqual([
        {
          source: "option",
          option: "a",
          path: OPTION_PATH,
          file: `pages/${FEATURE}/options/a.png`,
          sha256: sha256(t.c.pages.get("a")!),
          width: 300,
          height: 200,
          regions: [
            {
              component: "example-button",
              variant: null,
              x: 30,
              y: 40,
              width: 100,
              height: 50,
            },
          ],
        },
        {
          source: "option",
          option: "b",
          path: `${FEATURE}/options/b`,
          file: `pages/${FEATURE}/options/b.png`,
          sha256: sha256(t.c.pages.get("b")!),
          width: 120,
          height: 80,
          regions: [],
        },
      ]);
      expect(t.c.screenshots.reads, name).toEqual([
        `${REPO}@${HEAD}:screens`,
        `${REPO}@${HEAD}:options`,
      ]);
    }
  });

  it("links the run the screens bundle came from, records a null renderer when the manifest names none, and refuses a bad run id", async () => {
    const t = await setup();
    t.c.putScreens(["a", "b"], { renderer: false });
    (await screensBundle(t)).put(987654321);
    expect(await t.captures.capture(t.c.nodeId)).toMatchObject({ step: "opened" });
    const [gate] = await t.gates();
    expect((gate!.payload as { question: string }).question).toBe(
      visualApprovalQuestion(`https://github.com/${REPO}/actions/runs/987654321`),
    );
    expect(
      (await t.shots()).map((e) => (e.payload as { renderer: unknown }).renderer),
    ).toEqual([null, null, null]);
    expect(JSON.stringify(await t.shots())).not.toMatch(/https?:|actions\/runs/);

    for (const id of [0, -3, 1.5, Number.NaN]) {
      const bad = await setup();
      bad.c.putScreens(["a", "b"]);
      (await screensBundle(bad)).put(id);
      expect(await bad.captures.capture(bad.c.nodeId)).toEqual({
        nodeId: bad.c.nodeId,
        step: "refused",
        reason: "screens_bundle_unreadable",
        text: CAPTURE_REFUSAL_TEXT.screens_bundle_unreadable,
      });
      expect(await bad.shots()).toEqual([]);
      expect(await bad.gates()).toEqual([]);
    }
  });
});

describe("the due check the GitHub receiver asks before it starts the flow (unit: memory store, O-101)", () => {
  /** Only the reads the receiver's role may make (migration 0020); any other call throws. */
  const onlyReads = (t: Awaited<ReturnType<typeof setup>>): CaptureReadOps => ({
    getSetting: (key) => t.f.store.getSetting(key),
    getNode: (id) => t.f.store.getNode(id),
    listRuns: (filter) => t.f.store.listRuns(filter),
    listEvidence: (filter) => t.f.store.listEvidence(filter),
  });

  it("is due exactly until capture captures the head, and again on a new head", async () => {
    const t = await setup();
    const reads = createCaptureReads(t.f.contracts);
    expect(await reads.due(onlyReads(t), t.c.nodeId)).toEqual({
      due: true,
      headSha: HEAD,
    });
    expect((await t.captures.capture(t.c.nodeId)).step).toBe("opened");
    expect(await reads.due(onlyReads(t), t.c.nodeId)).toEqual({
      due: false,
      reason: "already_captured",
    });
    expect((await t.captures.capture(t.c.nodeId)).step).toBe("already_captured");
    // Didi's answer closes the request; the head stays captured for both.
    const [gate] = await t.gates();
    await createLibrary(t.f.deps).answerGateRequest(
      gate!.id,
      approvalDecision(gate!, {
        choice: "changes_requested",
        words: "Make b's button larger.",
        approvers: ["anonymous"],
        options: ["b"],
      }),
    );
    expect(await reads.due(onlyReads(t), t.c.nodeId)).toMatchObject({ due: false });
    expect((await t.captures.capture(t.c.nodeId)).step).toBe("already_captured");
    t.f.advanceMinutes(5);
    await t.c.ciAt(NEXT, ["a", "b"]);
    expect(await reads.due(onlyReads(t), t.c.nodeId)).toEqual({
      due: true,
      headSha: NEXT,
    });
  });

  it("waits for the same reasons capture waits, under the same names", async () => {
    const cases: [
      string,
      () => Promise<{ t: Awaited<ReturnType<typeof setup>>; id: string }>,
    ][] = [
      [
        "kill_switch",
        async () => {
          const t = await setup();
          await t.f.setting("kill_switch", true);
          return { t, id: t.c.nodeId };
        },
      ],
      [
        "dry_run",
        async () => {
          const t = await setup();
          await t.f.setting("dry_run", true);
          return { t, id: t.c.nodeId };
        },
      ],
      [
        "no_item",
        async () => {
          const t = await setup();
          return { t, id: "50000000-0000-4000-8000-999999999999" };
        },
      ],
      [
        "not_exploring",
        async () => {
          const t = await setup();
          return { t, id: (await t.f.node("in_development")).id };
        },
      ],
      [
        "designer_running",
        async () => {
          const t = await setup({ designerRun: { endedAt: null, outcome: null } });
          return { t, id: t.c.nodeId };
        },
      ],
      [
        "no_designer_report",
        async () => {
          const t = await setup({ designerRun: { outcome: "fail" } });
          return { t, id: t.c.nodeId };
        },
      ],
      [
        "no_head",
        async () => {
          const t = await setup();
          const node = await t.f.node("in_design_exploration", { track: "design" });
          await t.f.run(node.id, "designer", 30, {
            endedAt: t.f.clock.now(),
            outcome: "success",
          });
          return { t, id: node.id };
        },
      ],
    ];
    for (const [reason, make] of cases) {
      const { t, id } = await make();
      const reads = createCaptureReads(t.f.contracts);
      expect(await reads.due(onlyReads(t), id), reason).toEqual({ due: false, reason });
      expect(await t.captures.capture(id), reason).toEqual({
        nodeId: id,
        step: reason,
      });
    }
  });

  it("is due when capture would read CI's bundle, whatever the bundle then holds", async () => {
    // A head CI has not rendered yet: due, and capture then waits for the bundle.
    const t = await setup({ bundle: false });
    expect(
      await createCaptureReads(t.f.contracts).due(onlyReads(t), t.c.nodeId),
    ).toEqual({ due: true, headSha: HEAD });
    expect((await t.captures.capture(t.c.nodeId)).step).toBe("bundle_missing");
  });
});

/** Puts the item's head into each refusal the Designer caused (O-89). */
const DESIGNER_CAUSED: Partial<
  Record<
    (typeof DESIGNER_REFUSALS)[number],
    (t: Awaited<ReturnType<typeof setup>>) => Promise<unknown>
  >
> = {
  screenshot_pipeline_changed: (t) =>
    t.c.ciAt(HEAD, ["a", "b"], ["scripts/render-screenshots.ts"]),
  no_option_folders: (t) => t.c.ciAt(HEAD, [], ["components/x/X.tsx"]),
  more_than_one_feature: (t) =>
    t.c.ciAt(HEAD, ["a", "b"], ["design/gallery/other-feature/options/c/index.html"]),
  too_few_options: async (t) => {
    await t.c.ciAt(HEAD, ["a"]);
    t.c.putOptions(["a"]);
  },
  too_many_options: async (t) => {
    const names = Array.from({ length: MAX_CAPTURED_OPTIONS + 1 }, (_, i) => `o${i}`);
    await t.c.ciAt(HEAD, names);
    t.c.putOptions(names);
  },
  screen_options_not_two: async (t) => t.c.putScreens(["a"]),
};

/** The Designer run's start, recorded as the dispatch records it, so a fix round can follow. */
const started = (t: Awaited<ReturnType<typeof setup>>, runId: string) =>
  t.f.evidence(
    t.c.nodeId,
    "dispatch_record",
    { repo: REPO, branch: `foreman/${t.c.nodeId}` },
    { runId },
  );

describe("capture refusals and the failure count (unit: memory store, O-89)", () => {
  it.each([...DESIGNER_REFUSALS])(
    "%s counts one failure once per head and sends the item back with the refusal's fixed text",
    async (reason) => {
      const t = await setup();
      await started(t, t.c.designerRun.id);
      const arrange = DESIGNER_CAUSED[reason];
      expect(arrange).toBeDefined();
      await arrange!(t);
      expect(await t.captures.capture(t.c.nodeId)).toMatchObject({
        step: "refused",
        reason,
        text: CAPTURE_REFUSAL_TEXT[reason],
        failureCount: { counted: true, failures: 1 },
      });
      // The reconcile pass asks again on the same head: nothing more is counted.
      expect(await t.captures.capture(t.c.nodeId)).toMatchObject({
        reason,
        failureCount: { counted: "already_counted", failures: 1 },
      });
      expect(await t.f.store.getCounter(t.c.nodeId, "failure")).toBe(1);
      const rows = await t.f.store.listEvidence({
        nodeId: t.c.nodeId,
        kind: "failure_count",
      });
      expect(rows).toEqual([
        expect.objectContaining({
          runId: t.c.designerRun.id,
          commitSha: HEAD,
          ref: captureRefusalKey(t.c.nodeId, HEAD, t.c.designerRun.id),
          recordedBy: "runner",
          payload: {
            cause: "capture_refused",
            refusal: reason,
            failedGuards: ["options_attached"],
          },
        }),
      ]);
      // The same send-back path as a refused done report: a fix round is due on the same branch,
      // and its input says why with the refusal's fixed text.
      const builderRuns = createBuilderRuns(t.f.deps);
      expect(await builderRuns.check(t.c.nodeId)).toEqual({
        due: true,
        nodeId: t.c.nodeId,
        role: "designer",
        cause: "refused",
      });
      expect(await builderRuns.returnReason(t.c.nodeId)).toEqual({
        kind: "capture_refused",
        refusal: reason,
        text: CAPTURE_REFUSAL_TEXT[reason],
        commitSha: HEAD,
        earlier: null,
      });
      // Nothing is opened or recorded for Didi, and the item stays In design exploration.
      expect(await t.gates()).toEqual([]);
      expect(await t.shots()).toEqual([]);
      expect((await t.f.store.getNode(t.c.nodeId))?.state).toBe(
        "in_design_exploration",
      );
    },
  );

  it("a pass asking again counts nothing more; a fix round that pushes nothing counts once more (D-293); a new head counts again", async () => {
    const t = await setup({ names: ["a"] });
    await started(t, t.c.designerRun.id);
    await t.captures.capture(t.c.nodeId);
    // The reconcile pass asking again for the same run and head counts nothing more.
    expect(await t.captures.capture(t.c.nodeId)).toMatchObject({
      failureCount: { counted: "already_counted", failures: 1 },
    });
    // The fix round's run ends on the same head: one more failure, and another fix round is due.
    t.f.advanceMinutes(10);
    const again = await t.f.run(t.c.nodeId, "designer", 0, {
      endedAt: t.f.clock.now(),
      outcome: "success",
    });
    await started(t, again.id);
    expect(await t.captures.capture(t.c.nodeId)).toMatchObject({
      failureCount: { counted: true, failures: 2 },
    });
    expect(await t.captures.capture(t.c.nodeId)).toMatchObject({
      failureCount: { counted: "already_counted", failures: 2 },
    });
    expect(await createBuilderRuns(t.f.deps).check(t.c.nodeId)).toMatchObject({
      due: true,
      cause: "refused",
    });
    // A new head with the same mistake is a new failure; the third escalates to the Council.
    t.f.advanceMinutes(1);
    await t.c.ciAt(NEXT, ["a"]);
    t.c.putOptions(["a"], { sha: NEXT });
    expect(await t.captures.capture(t.c.nodeId)).toMatchObject({
      reason: "too_few_options",
      failureCount: {
        counted: true,
        failures: 3,
        escalation: { outcome: "applied", toState: "escalated_to_council" },
      },
    });
  });

  it("the third counted refusal escalates the item to the Council, as other Designer failures do", async () => {
    const t = await setup({ names: ["a"] });
    const heads = [HEAD, NEXT, BUILD];
    let last: unknown;
    for (const [i, sha] of heads.entries()) {
      if (i > 0) {
        t.f.advanceMinutes(1);
        await t.c.ciAt(sha, ["a"]);
        t.c.putOptions(["a"], { sha });
      }
      last = await t.captures.capture(t.c.nodeId);
    }
    expect(last).toMatchObject({
      failureCount: {
        counted: true,
        failures: 3,
        escalation: { outcome: "applied", toState: "escalated_to_council" },
      },
    });
    expect((await t.f.store.getNode(t.c.nodeId))?.state).toBe("escalated_to_council");
  });

  it("counts nothing for a refusal the Designer did not cause, or a wait", async () => {
    const cases: [
      string,
      (t: Awaited<ReturnType<typeof setup>>) => Promise<unknown>,
    ][] = [
      [
        "changed_paths_unknown",
        (t) =>
          t.f.evidence(
            t.c.nodeId,
            "ci_run",
            { conclusion: "success", pr: 7 },
            { commitSha: HEAD },
          ),
      ],
      [
        "bundle_invalid",
        async (t) =>
          t.c.screenshots.put(REPO, HEAD, "options", {
            manifest: { foremanScreenshots: 1, kind: "options", commit: NEXT },
            files: new Map(),
          }),
      ],
      [
        "option_file_changed",
        async (t) => {
          const bundle = await t.c.screenshots.read(REPO, HEAD, "options");
          t.c.screenshots.put(REPO, HEAD, "options", {
            manifest: bundle!.manifest,
            files: new Map(),
          });
        },
      ],
      [
        "screens_bundle_invalid",
        async (t) =>
          t.c.screenshots.put(REPO, HEAD, "screens", {
            manifest: { foremanScreenshots: 2, kind: "screens", commit: NEXT },
            files: new Map(),
          }),
      ],
      [
        "screen_file_changed",
        async (t) => {
          t.c.putScreens(["a", "b"]);
          const bundle = await t.c.screenshots.read(REPO, HEAD, "screens");
          t.c.screenshots.put(REPO, HEAD, "screens", {
            manifest: bundle!.manifest,
            files: new Map(),
          });
        },
      ],
      [
        // CI has not rendered the head yet: a wait, not a refusal.
        "bundle_missing",
        async () => undefined,
      ],
    ];
    for (const [expected, arrange] of cases) {
      const t = await setup({ bundle: expected !== "bundle_missing" });
      await arrange(t);
      const step = await t.captures.capture(t.c.nodeId);
      expect(step).toMatchObject(
        expected === "bundle_missing" ? { step: expected } : { reason: expected },
      );
      expect(step).not.toHaveProperty("failureCount");
      expect(await t.f.store.getCounter(t.c.nodeId, "failure")).toBe(0);
      expect(
        await t.f.store.listEvidence({ nodeId: t.c.nodeId, kind: "failure_count" }),
      ).toEqual([]);
    }
    // The port refusing (no runner App yet, or GitHub failing) is not the Designer's either,
    // whether it refuses the screens bundle or, after a screens bundle with none of the item's
    // screens, the options bundle.
    for (const [refused, reason] of [
      ["screens", "screens_bundle_unreadable"],
      ["options", "bundle_unreadable"],
    ] as const) {
      const unreadable = await setup();
      unreadable.c.putScreens([]);
      const step = await createOptionCaptures({
        ...unreadable.f.deps,
        screenshots: {
          read: async (repo, sha, kind) => {
            if (kind === refused) throw new Error("not built");
            return unreadable.c.screenshots.read(repo, sha, kind);
          },
        },
        png: pngCodec,
      }).capture(unreadable.c.nodeId);
      expect(step).toEqual({
        nodeId: unreadable.c.nodeId,
        step: "refused",
        reason,
        text: CAPTURE_REFUSAL_TEXT[reason],
      });
      expect(await unreadable.f.store.getCounter(unreadable.c.nodeId, "failure")).toBe(
        0,
      );
    }
  });

  it("counts nothing for a Designer-caused refusal in dry run or under the kill switch", async () => {
    for (const [key, value] of [
      ["dry_run", true],
      ["kill_switch", true],
    ] as const) {
      const t = await setup({ names: ["a"] });
      await t.f.setting(key, value);
      expect(await t.captures.capture(t.c.nodeId)).toEqual({
        nodeId: t.c.nodeId,
        step: key,
      });
      expect(await t.f.store.getCounter(t.c.nodeId, "failure")).toBe(0);
    }
  });
});

describe("the CI run link on the visual-approval request (unit: memory store, O-89)", () => {
  it("carries the run id from the bundle read into the link", async () => {
    const t = await setup({ bundle: false });
    t.c.putOptions(["a", "b"]);
    const read = await t.c.screenshots.read(REPO, HEAD, "options");
    t.c.screenshots.put(REPO, HEAD, "options", {
      manifest: read!.manifest,
      files: new Map(
        ["a", "b"].map((o) => [
          `pages/${FEATURE}/options/${o}.png`,
          t.c.pages.get(o) as Uint8Array,
        ]),
      ),
      workflowRunId: 987654321,
    });
    expect(await t.captures.capture(t.c.nodeId)).toMatchObject({ step: "opened" });
    const [gate] = await t.gates();
    expect((gate!.payload as { question: string }).question).toBe(
      visualApprovalQuestion(`https://github.com/${REPO}/actions/runs/987654321`),
    );
  });

  it("refuses a run id that is not a positive safe integer, recording nothing and opening nothing", async () => {
    for (const id of [0, -3, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN]) {
      const t = await setup();
      const read = await t.c.screenshots.read(REPO, HEAD, "options");
      t.c.screenshots.put(REPO, HEAD, "options", {
        manifest: read!.manifest,
        files: new Map(
          ["a", "b"].map((o) => [
            `pages/${FEATURE}/options/${o}.png`,
            t.c.pages.get(o) as Uint8Array,
          ]),
        ),
        workflowRunId: id,
      });
      expect(await t.captures.capture(t.c.nodeId)).toEqual({
        nodeId: t.c.nodeId,
        step: "refused",
        reason: "bundle_unreadable",
        text: CAPTURE_REFUSAL_TEXT.bundle_unreadable,
      });
      expect(await t.gates()).toEqual([]);
      expect(await t.shots()).toEqual([]);
    }
  });

  it("builds the link only from a valid repository name and run id", () => {
    expect(ciRunLink(REPO, 12)).toBe(`https://github.com/${REPO}/actions/runs/12`);
    for (const repo of ["../x", "a/b/c", "a b/c", "", "a/b?x=1"]) {
      expect(ciRunLink(repo, 12)).toBe(null);
    }
    for (const id of ["12", 0, -1, 2.5, null, undefined, Number.MAX_SAFE_INTEGER + 2]) {
      expect(ciRunLink(REPO, id)).toBe(null);
    }
  });

  it("links CI's run on a public repository: records the screenshots and opens the request with the link (D-348, O-108)", async () => {
    // The fixture's repository is public, as every project repository is (D-348). Capture asks
    // nothing about the repository's visibility: the bundle read is its only GitHub read.
    const t = await setup();
    const step = await t.captures.capture(t.c.nodeId);
    expect(step).toMatchObject({ step: "opened", headSha: HEAD, options: ["a", "b"] });
    const [gate] = await t.gates();
    expect(gate).toMatchObject({
      kind: "visual_approval",
      owner: "didi",
      status: "open",
      payload: {
        question: visualApprovalQuestion(
          `https://github.com/${REPO}/actions/runs/${FAKE_WORKFLOW_RUN_ID}`,
        ),
      },
    });
    expect(await t.shots()).toHaveLength(2);
    expect(t.c.screenshots.reads).toEqual([
      `${REPO}@${HEAD}:screens`,
      `${REPO}@${HEAD}:options`,
    ]);
    expect(await t.f.store.getCounter(t.c.nodeId, "failure")).toBe(0);
  });

  it("puts the link only on the request: not in the step, the evidence or the Designer's input", async () => {
    const t = await setup();
    const step = await t.captures.capture(t.c.nodeId);
    expect(JSON.stringify(step)).not.toMatch(/https?:|actions\/runs/);
    expect(JSON.stringify(await t.shots())).not.toMatch(/https?:|actions\/runs/);
    expect(
      JSON.stringify(await createBuilderRuns(t.f.deps).returnReason(t.c.nodeId)),
    ).not.toMatch(/https?:/);
  });
});

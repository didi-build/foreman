// Unit seam: the visual comparison (D-242, D-250, D-281) on the memory store, the real machine-2
// contracts and QA's real bot file schema, with CI's bundles and the repo's folder ids in fake
// ports and synthetic PNGs. Covers the manifest check, the spec section, the plan and input (the
// approved option's image from the head's render, and the check that its folder is unchanged
// since capture), the answer's check, the outcome, and the record the runner writes, which the
// merge guard then reads.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { decodePng, encodePng, pngCodec } from "../src/adapters/screenshots/png.ts";
import {
  isPinnedImage,
  rasterFingerprint,
  readRenderer,
} from "../src/core/screenshot-manifest.ts";
import { escalationTriggerMet } from "../src/core/guards/escalation.ts";
import {
  noFailedQaVerdictOnHead,
  qaFailedWithFindings,
  qaVerdictIndependentOnHead,
} from "../src/core/guards/review.ts";
import {
  APPROVED_OPTION_CHANGED_REASON,
  approvedOption,
  approvedOptionRecord,
  comparedShots,
  createVisualComparisons,
  MAX_VISUAL_PAIRS,
  type GalleryShot,
  type OptionRegion,
  readScreenshotManifest,
  OPTION_MARKERS,
  readVisualAnswer,
  regionFromMarker,
  specSection,
  visualImageLabels,
  visualOutcome,
  visualPairsFromLabels,
  visualRerunCheck,
} from "../src/core/visual-comparison.ts";
import { solidRaster } from "../src/core/visual-diff.ts";
import { createReconcileFixture, HEAD, REPO } from "./reconcile-fixture.ts";
import {
  answer,
  HEAD_CHANGED_PATHS,
  OPTION_COMMIT,
  OPTION_PATH,
  setupVisual,
  SPEC,
} from "./visual-fixture.ts";

async function setup() {
  const f = await createReconcileFixture();
  await f.setting("dry_run", false);
  const v = await setupVisual(f);
  const visual = createVisualComparisons({
    ...f.deps,
    screenshots: v.screenshots,
    repoFolders: v.repoFolders,
    png: pngCodec,
  });
  return { f, v, visual };
}

const pairs = [{ component: "example-button", variant: "Primary" }];

describe("readScreenshotManifest", () => {
  const gallery = (extra: Record<string, unknown> = {}) => ({
    foremanScreenshots: 1,
    kind: "gallery",
    commit: HEAD,
    shots: [
      {
        component: "example-button",
        variant: "Primary",
        file: "gallery/a.png",
        sha256: "0".repeat(64),
        width: 10,
        height: 10,
        specPath: "design/gallery/example-button/spec.md",
      },
    ],
    specs: [],
    ...extra,
  });

  it("reads a gallery manifest for its commit", () => {
    expect(readScreenshotManifest(gallery(), HEAD, "gallery")).toMatchObject({
      manifest: { kind: "gallery", shots: [{ component: "example-button" }] },
    });
  });

  it("refuses another commit, another kind, an unknown field, a path out of the bundle and a duplicate", () => {
    expect(readScreenshotManifest(gallery(), "a".repeat(40), "gallery")).toEqual({
      problem: "the manifest names another commit",
    });
    expect(readScreenshotManifest(gallery(), HEAD, "options")).toHaveProperty(
      "problem",
    );
    expect(
      readScreenshotManifest(gallery({ extra: 1 }), HEAD, "gallery"),
    ).toHaveProperty("problem");
    const shot = (gallery().shots as Record<string, unknown>[])[0];
    expect(
      readScreenshotManifest(
        gallery({ shots: [{ ...shot, file: "../secret.png" }] }),
        HEAD,
        "gallery",
      ),
    ).toHaveProperty("problem");
    expect(
      readScreenshotManifest(gallery({ shots: [shot, shot] }), HEAD, "gallery"),
    ).toEqual({
      problem: "the manifest lists a component variant twice",
    });
  });

  it("reads the optional renderer and refuses a malformed one (ADR 0120 6.2, D-540)", () => {
    const image = `mcr.microsoft.com/playwright:v1.65.1-noble@sha256:${"d".repeat(64)}`;
    const renderer = { image, browser: "159.0.8154.6" };
    expect(
      readScreenshotManifest(gallery({ renderer }), HEAD, "gallery"),
    ).toMatchObject({
      manifest: { renderer },
    });
    const local = { image: null, browser: "159.0.8154.6" };
    expect(
      readScreenshotManifest(gallery({ renderer: local }), HEAD, "gallery"),
    ).toMatchObject({ manifest: { renderer: local } });
    // Absent, as in every bundle written before it existed: read as before, with no renderer.
    const before = readScreenshotManifest(gallery(), HEAD, "gallery");
    expect(before).toHaveProperty("manifest");
    expect((before as { manifest: object }).manifest).not.toHaveProperty("renderer");

    for (const bad of [
      null,
      "159.0.8154.6",
      { image },
      { ...renderer, extra: 1 },
      { ...renderer, image: "mcr.microsoft.com/playwright:v1.65.1-noble" },
      { ...renderer, image: `playwright@sha256:${"d".repeat(63)}` },
      { ...renderer, browser: "159.0.8154.6 beta" },
      { ...renderer, browser: "" },
    ]) {
      expect(
        readScreenshotManifest(gallery({ renderer: bad }), HEAD, "gallery"),
      ).toEqual({
        problem: "the manifest's renderer is malformed",
      });
    }
    expect(isPinnedImage(image)).toBe(true);
    expect(readRenderer(renderer)).toEqual(renderer);
  });

  it("refuses an option region outside its page and an option outside its options folder", () => {
    const options = (region: Record<string, unknown>, path = OPTION_PATH) => ({
      foremanScreenshots: 1,
      kind: "options",
      commit: OPTION_COMMIT,
      options: [
        {
          option: "a",
          path,
          file: "a.png",
          sha256: "0".repeat(64),
          width: 50,
          height: 50,
          regions: [region],
        },
      ],
    });
    const inside = {
      component: "example-button",
      variant: null,
      x: 0,
      y: 0,
      width: 50,
      height: 50,
    };
    expect(
      readScreenshotManifest(options(inside), OPTION_COMMIT, "options"),
    ).toHaveProperty("manifest");
    expect(
      readScreenshotManifest(options({ ...inside, x: 1 }), OPTION_COMMIT, "options"),
    ).toHaveProperty("problem");
    expect(
      readScreenshotManifest(
        options(inside, "design/gallery/example-button/options/b"),
        OPTION_COMMIT,
        "options",
      ),
    ).toHaveProperty("problem");
  });

  it("reads a head-options manifest unique by folder, so two features may each keep an option of one name (D-281)", () => {
    const entry = (path: string) => ({
      option: "a",
      path,
      file: `pages/${path}.png`,
      sha256: "0".repeat(64),
      width: 50,
      height: 50,
      regions: [],
    });
    const manifest = (kind: string, paths: string[]) => ({
      foremanScreenshots: 1,
      kind,
      commit: HEAD,
      options: paths.map(entry),
    });
    const two = [OPTION_PATH, "design/gallery/other-feature/options/a"];
    expect(
      readScreenshotManifest(manifest("head-options", two), HEAD, "head-options"),
    ).toMatchObject({ manifest: { kind: "head-options", options: [{}, {}] } });
    // The options bundle stays unique by name, as before.
    expect(readScreenshotManifest(manifest("options", two), HEAD, "options")).toEqual({
      problem: "the manifest lists an option twice",
    });
    expect(
      readScreenshotManifest(
        manifest("head-options", [OPTION_PATH, OPTION_PATH]),
        HEAD,
        "head-options",
      ),
    ).toEqual({ problem: "the manifest lists an option twice" });
    expect(
      readScreenshotManifest(manifest("options", [OPTION_PATH]), HEAD, "head-options"),
    ).toEqual({ problem: "the manifest is of the other kind" });
  });
});

describe("rasterFingerprint (ADR 0120 section 5)", () => {
  it("is SHA-256 over the width and height, 4 bytes big-endian each, then the RGBA bytes", () => {
    const raster = {
      width: 1,
      height: 2,
      data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    };
    const expected = createHash("sha256")
      .update(new Uint8Array([0, 0, 0, 1, 0, 0, 0, 2, 1, 2, 3, 4, 5, 6, 7, 8]))
      .digest("hex");
    expect(rasterFingerprint(raster)).toBe(expected);
  });

  it("changes with one pixel and with the size, and reads the pixels, not the PNG's bytes", () => {
    const base = solidRaster(4, 4, [255, 255, 255, 255]);
    const one = { ...base, data: Uint8Array.from(base.data) };
    one.data[5 * 4] = 254;
    expect(rasterFingerprint(one)).not.toBe(rasterFingerprint(base));
    // The same bytes laid out as 2 by 8 are another image.
    expect(rasterFingerprint({ ...base, width: 2, height: 8 })).not.toBe(
      rasterFingerprint(base),
    );
    // Through the PNG reader, an image written twice gives the same fingerprint.
    expect(rasterFingerprint(decodePng(encodePng(base)))).toBe(rasterFingerprint(base));
  });
});

describe("specSection", () => {
  it("takes the component's heading up to the next one at its level", () => {
    const section = specSection(SPEC, "example-button");
    expect(section.startsWith("## ExampleButton")).toBe(true);
    expect(section).toContain("40 pixels wide");
    expect(section).not.toContain("Not about the button");
  });

  it("gives the whole spec when no heading names the component", () => {
    expect(specSection(SPEC, "other-thing")).toContain("Not about the button");
  });
});

describe("readVisualAnswer and visualOutcome", () => {
  it("accepts one entry per pair and reads the outcome", () => {
    for (const [result, outcome] of [
      ["match", "match"],
      ["differs", "differs"],
      ["cannot_tell", "cannot_tell"],
    ] as const) {
      const read = readVisualAnswer(answer(result), pairs);
      if (!("answer" in read)) throw new Error(read.problem);
      expect(visualOutcome(read.answer)).toBe(outcome);
    }
  });

  it("is differs when any pair differs, and passes only when every pair matches", () => {
    const entry = (variant: string, result: string) => ({
      component: "example-button",
      variant,
      result,
      findings: result === "match" ? [] : [{ what: "x", specLine: "" }],
    });
    const two = [...pairs, { component: "example-button", variant: "Disabled" }];
    const read = (a: string, b: string) => {
      const r = readVisualAnswer(
        { components: [entry("Primary", a), entry("Disabled", b)] },
        two,
      );
      if (!("answer" in r)) throw new Error(r.problem);
      return visualOutcome(r.answer);
    };
    expect(read("match", "match")).toBe("match");
    expect(read("cannot_tell", "differs")).toBe("differs");
    expect(read("match", "cannot_tell")).toBe("cannot_tell");
  });

  it("refuses a missing pair, an extra pair, a match with findings and a differs without", () => {
    expect(readVisualAnswer({ components: [] }, pairs)).toEqual({
      problem: "the answer leaves out a compared pair",
    });
    const wrong = answer("match");
    (wrong.components[0] as { variant: string }).variant = "Other";
    expect(readVisualAnswer(wrong, pairs)).toHaveProperty("problem");
    const matchWithFindings = answer("differs");
    (matchWithFindings.components[0] as { result: string }).result = "match";
    expect(readVisualAnswer(matchWithFindings, pairs)).toHaveProperty("problem");
    const differsBare = answer("match");
    (differsBare.components[0] as { result: string }).result = "differs";
    expect(readVisualAnswer(differsBare, pairs)).toHaveProperty("problem");
  });

  it("refuses out-of-scope findings of the wrong shape (D-244)", () => {
    expect(
      readVisualAnswer(answer("match", { outOfScopeFindings: [{ title: "" }] }), pairs),
    ).toHaveProperty("problem");
  });
});

describe("the approved option", () => {
  it("is the option Didi's approval names, with its folder and capture commit", async () => {
    const { f, v } = await setup();
    expect(await approvedOption(f.store, v.nodeId)).toBe("a");
    expect(await approvedOptionRecord(f.store, v.nodeId)).toEqual({
      name: "a",
      path: OPTION_PATH,
      commitSha: OPTION_COMMIT,
    });
  });

  it("is null for an item whose approval names no option", async () => {
    const { f } = await setup();
    const other = await f.node("writing_spec", { track: "design" });
    expect(await approvedOptionRecord(f.store, other.id)).toBeNull();
  });
});

describe("the plan and the run's input", () => {
  it("crops the approved option to the component and locates no difference for a faithful build", async () => {
    const { v, visual } = await setup();
    const plan = await visual.plan(v.nodeId, HEAD);
    if (!plan.ready) throw new Error(plan.reason);
    expect(plan.option).toEqual({ name: "a", commitSha: OPTION_COMMIT });
    expect(plan.pairs).toHaveLength(1);
    expect(plan.pairs[0]).toMatchObject({
      component: "example-button",
      variant: "Primary",
      located: true,
    });
    expect(plan.pairs[0]?.summary?.changedPixels).toBe(0);
  });

  it("crops by the head render's markers: the component's region for the variant first, then the component's own (D-255, D-281)", async () => {
    const { v, visual } = await setup();
    const marked = (variant: string | null, x: number, y: number) => {
      const region = regionFromMarker(
        variant === null
          ? { "data-component": "example-button" }
          : { "data-component": "example-button", "data-variant": variant },
        { x, y, width: 100, height: 50 },
      );
      if (!region) throw new Error("not a marker");
      return region;
    };
    // The element marked for any variant sits on white page; the one for Primary on the button.
    v.putHeadOption({ regions: [marked(null, 150, 120), marked("Primary", 30, 40)] });
    const plan = await visual.plan(v.nodeId, HEAD);
    if (!plan.ready) throw new Error(plan.reason);
    expect(plan.pairs[0]?.located).toBe(true);
    expect(plan.pairs[0]?.summary?.changedPixels).toBe(0);
  });

  it("compares only the variants the approved option marks, so a gallery with more states than the cap still plans (D-536)", async () => {
    const { v, visual } = await setup();
    // foreman-app PR 10's shape: many gallery states of one component, the option showing one.
    const states = Array.from({ length: MAX_VISUAL_PAIRS + 5 }, (_, i) => `State${i}`);
    v.putGallery({ variants: states });
    const marked = regionFromMarker(
      { "data-component": "example-button", "data-variant": "Primary" },
      { x: 30, y: 40, width: 100, height: 50 },
    );
    if (!marked) throw new Error("not a marker");
    v.putHeadOption({ regions: [marked] });
    const plan = await visual.plan(v.nodeId, HEAD);
    if (!plan.ready) throw new Error(plan.reason);
    expect(plan.pairs.map((p) => [p.component, p.variant, p.located])).toEqual([
      ["example-button", "Primary", true],
    ]);
    expect(plan.pairs[0]?.summary?.changedPixels).toBe(0);
  });

  it("still refuses when the option marks more variants than the cap (D-536)", async () => {
    const { v, visual } = await setup();
    const states = Array.from({ length: MAX_VISUAL_PAIRS }, (_, i) => `State${i}`);
    v.putGallery({ variants: states });
    const regions = ["Primary", ...states].map((variant, i) => {
      const region = regionFromMarker(
        { "data-component": "example-button", "data-variant": variant },
        { x: 0, y: i * 5, width: 10, height: 5 },
      );
      if (!region) throw new Error("not a marker");
      return region;
    });
    v.putHeadOption({ regions });
    expect(await visual.taskFor(v.nodeId, HEAD)).toEqual({
      refused: "too_many_components",
    });
  });

  it("picks each marked variant's shot, else the component's first, once each; an unmarked component gets its first shot on the whole page (D-536)", () => {
    const shot = (component: string, variant: string): GalleryShot => ({
      component,
      variant,
      file: `gallery/${component}--${variant}.png`,
      sha256: "0".repeat(64),
      width: 10,
      height: 10,
      specPath: "design/gallery/chat/spec.md",
    });
    const region = (component: string, variant: string | null): OptionRegion => ({
      component,
      variant,
      x: 0,
      y: 0,
      width: 5,
      height: 5,
    });
    const shots = [
      shot("bubble", "council"),
      shot("bubble", "didi"),
      shot("bubble", "didi-draft"),
      shot("bubble", "very-long"),
      shot("bubble", "empty"),
      shot("question", "with-recommendation"),
      shot("question", "loading"),
      shot("card", "compact"),
    ];
    const pick = (component: string, regions: OptionRegion[]) =>
      comparedShots(component, shots, regions).map((c) => [
        c.shot.variant,
        c.region?.variant,
      ]);
    // The variants the option shows, and none of the states it does not.
    expect(
      pick("bubble", [
        region("bubble", "council"),
        region("bubble", "didi"),
        region("bubble", "didi-draft"),
      ]),
    ).toEqual([
      ["council", "council"],
      ["didi", "didi"],
      ["didi-draft", "didi-draft"],
    ]);
    // A region with no variant takes the first shot; an exact variant wins over it.
    expect(pick("question", [region("question", null)])).toEqual([
      ["with-recommendation", null],
    ]);
    expect(
      pick("bubble", [region("bubble", null), region("bubble", "council")]),
    ).toEqual([["council", "council"]]);
    // A variant the gallery lacks takes the first shot, once.
    expect(pick("card", [region("card", "full"), region("card", "pinned")])).toEqual([
      ["compact", "full"],
    ]);
    // Not marked: the first shot on the whole page. Not in the gallery: nothing.
    expect(pick("question", [region("bubble", "council")])).toEqual([
      ["with-recommendation", undefined],
    ]);
    expect(pick("missing", [])).toEqual([]);
  });

  it("reads a marked element as a region, and no other element", () => {
    const box = { x: 1, y: 2, width: 3, height: 4 };
    expect(OPTION_MARKERS).toEqual({
      component: "data-component",
      variant: "data-variant",
    });
    expect(regionFromMarker({ "data-component": "example-button" }, box)).toEqual({
      component: "example-button",
      variant: null,
      ...box,
    });
    expect(
      regionFromMarker(
        { "data-component": "example-button", "data-variant": "Primary" },
        box,
      ),
    ).toMatchObject({ variant: "Primary" });
    expect(regionFromMarker({ "data-variant": "Primary" }, box)).toBeNull();
    expect(regionFromMarker({ "data-component": "Example Button" }, box)).toBeNull();
    expect(
      regionFromMarker({ "data-component": "a", "data-variant": "x\n## y" }, box),
    ).toBeNull();
  });

  it("locates a planted colour change", async () => {
    const { v, visual } = await setup();
    v.putGallery({ differs: true });
    const plan = await visual.plan(v.nodeId, HEAD);
    if (!plan.ready) throw new Error(plan.reason);
    expect(plan.pairs[0]?.summary?.changedPixels).toBeGreaterThan(2000);
    expect(plan.pairs[0]?.summary?.regions).toHaveLength(1);
  });

  it("builds the input and images, approved then built, with the summary and the spec section", async () => {
    const { v, visual } = await setup();
    const task = await visual.taskFor(v.nodeId, HEAD);
    if ("refused" in task) throw new Error(task.refused);
    expect(task.images.map((i) => i.label)).toEqual([
      "Image 1: the approved option, component example-button, variant Primary",
      "Image 2: the built component at the head commit, component example-button, variant Primary",
    ]);
    // The image reads the compared pairs back from these labels for its second try (D-524).
    expect(visualPairsFromLabels(task.images.map((i) => i.label))).toEqual([
      { component: "example-button", variant: "Primary" },
    ]);
    expect(decodePng(task.images[0]?.png as Uint8Array).width).toBe(80);
    expect(task.input).toContain("## Pair 1 of 1");
    expect(task.input).toContain("no changed pixels");
    expect(task.input).toContain("> - The label is 40 pixels wide.");
    expect(task.outputSchema).toHaveProperty("properties.components");
  });

  it("compares with the head's render of the approved option, not the screenshot captured at exploration (D-281)", async () => {
    const { v, visual } = await setup();
    // The captured page is replaced by a red one in its bundle; the comparison never reads it.
    const red = encodePng(solidRaster(300, 200, [200, 40, 40, 255]));
    v.screenshots.put(REPO, OPTION_COMMIT, "options", {
      manifest: (await v.screenshots.read(REPO, OPTION_COMMIT, "options"))?.manifest,
      files: new Map([["options/a.png", red]]),
    });
    v.screenshots.reads.length = 0;
    const plan = await visual.plan(v.nodeId, HEAD);
    if (!plan.ready) throw new Error(plan.reason);
    expect(plan.option).toEqual({ name: "a", commitSha: OPTION_COMMIT });
    expect(plan.pairs[0]?.summary?.changedPixels).toBe(0);
    // Both images come from the head: the option render and the gallery, nothing else.
    expect(v.screenshots.reads).toEqual([
      `${REPO}@${HEAD}:head-options`,
      `${REPO}@${HEAD}:gallery`,
    ]);
    const task = await visual.taskFor(v.nodeId, HEAD);
    if ("refused" in task) throw new Error(task.refused);
    expect(task.input).toContain(
      `a, captured at commit ${OPTION_COMMIT}, unchanged since and rendered again at the head commit`,
    );
  });

  it("refuses when the approved option's folder changed since capture, or is gone at either commit, reading no bundle (D-281)", async () => {
    expect(APPROVED_OPTION_CHANGED_REASON).toBe(
      "can't compare: the approved option changed since Didi approved it",
    );
    for (const change of ["edited", "gone at head", "gone at capture"] as const) {
      const { v, visual } = await setup();
      if (change === "edited") v.putHeadOption({ tree: "8".repeat(40) });
      if (change === "gone at head") v.putHeadOption({ tree: null });
      if (change === "gone at capture")
        v.repoFolders.put(REPO, OPTION_COMMIT, OPTION_PATH, null);
      v.screenshots.reads.length = 0;
      expect(await visual.taskFor(v.nodeId, HEAD), change).toEqual({
        refused: "approved_option_changed",
      });
      expect(v.screenshots.reads, change).toEqual([]);
      expect(v.repoFolders.reads).toContain(`${REPO}@${HEAD}:${OPTION_PATH}`);
    }
  });

  it("records nothing for a run that ends after the approved option changed (D-281)", async () => {
    const { f, v, visual } = await setup();
    const run = await v.visualRun();
    v.putHeadOption({ tree: "8".repeat(40) });
    expect(await visual.recordAnswer(run.id, answer("match"))).toEqual({
      recorded: false,
      reason: "plan_unavailable",
      planRefusal: "approved_option_changed",
    });
    expect(
      await f.store.listEvidence({ nodeId: v.nodeId, kind: "visual_comparison" }),
    ).toEqual([]);
  });

  it("refuses with no head render, a bad one, one without the approved option, or a changed file", async () => {
    const none = await setup();
    const empty = createVisualComparisons({
      ...none.f.deps,
      screenshots: {
        read: async (repo, sha, kind) =>
          kind === "head-options" ? null : none.v.screenshots.read(repo, sha, kind),
      },
      repoFolders: none.v.repoFolders,
      png: pngCodec,
    });
    expect(await empty.taskFor(none.v.nodeId, HEAD)).toEqual({
      refused: "option_bundle_missing",
    });

    const bad = await setup();
    bad.v.screenshots.put(REPO, HEAD, "head-options", {
      manifest: { foremanScreenshots: 1, kind: "options", commit: HEAD, options: [] },
      files: new Map(),
    });
    expect(await bad.visual.taskFor(bad.v.nodeId, HEAD)).toEqual({
      refused: "option_bundle_invalid",
    });

    const other = await setup();
    const read = await other.v.screenshots.read(REPO, HEAD, "head-options");
    const manifest = read?.manifest as { options: { path: string }[] };
    other.v.screenshots.put(REPO, HEAD, "head-options", {
      manifest: {
        ...manifest,
        options: manifest.options.filter((o) => o.path !== OPTION_PATH),
      },
      files: new Map(),
    });
    expect(await other.visual.taskFor(other.v.nodeId, HEAD)).toEqual({
      refused: "option_not_rendered",
    });

    const { v, visual } = await setup();
    v.screenshots.put(REPO, HEAD, "head-options", {
      manifest: (await v.screenshots.read(REPO, HEAD, "head-options"))?.manifest,
      files: new Map([[`pages/${OPTION_PATH}.png`, new Uint8Array([1, 2, 3])]]),
    });
    expect(await visual.taskFor(v.nodeId, HEAD)).toEqual({
      refused: "option_file_changed",
    });

    const g = await setup();
    await g.f.evidence(g.v.nodeId, "spec_paths", {
      paths: ["design/gallery/example-button/spec.md"],
      components: ["example-button", "other-thing"],
      commits: [{ sha: "d".repeat(40), author: "foreman-designer[bot]" }],
      newFeatures: [],
      newFlows: [],
    });
    expect(await g.visual.taskFor(g.v.nodeId, HEAD)).toEqual({
      refused: "component_not_captured",
    });
  });

  it("refuses with no gallery bundle at the head and no approved option", async () => {
    const { f, v, visual } = await setup();
    const ci = { conclusion: "success", pr: 7, changedPaths: HEAD_CHANGED_PATHS };
    await f.evidence(v.nodeId, "ci_run", ci, { commitSha: "e".repeat(40) });
    v.putHeadOption({ sha: "e".repeat(40) });
    expect(await visual.taskFor(v.nodeId, "e".repeat(40))).toEqual({
      refused: "gallery_bundle_missing",
    });
    const other = await f.node("in_qa_review", { track: "design" });
    await f.evidence(other.id, "ci_run", ci, { commitSha: HEAD });
    await f.evidence(other.id, "spec_paths", {
      paths: ["design/x/y/spec.md"],
      components: ["example-button"],
      commits: [{ sha: "d".repeat(40), author: "foreman-designer[bot]" }],
      newFeatures: [],
      newFlows: [],
    });
    expect(await visual.taskFor(other.id, HEAD)).toEqual({
      refused: "no_approved_option",
    });
  });
});

describe("recordAnswer", () => {
  it("records a pass only when every component matches, once per run", async () => {
    const { f, v, visual } = await setup();
    const run = await v.visualRun();
    const first = await visual.recordAnswer(run.id, answer("match"));
    expect(first).toMatchObject({ recorded: true, pass: true, outcome: "match" });
    expect(await visual.recordAnswer(run.id, answer("differs"))).toMatchObject({
      recorded: "already_recorded",
      pass: true,
    });
    const rows = await f.store.listEvidence({
      nodeId: v.nodeId,
      kind: "visual_comparison",
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      commitSha: HEAD,
      runId: run.id,
      recordedBy: "runner",
    });
    expect(rows[0]?.payload).toMatchObject({
      pass: true,
      outcome: "match",
      option: "a",
      components: [
        {
          component: "example-button",
          variant: "Primary",
          result: "match",
          located: true,
        },
      ],
    });
  });

  it("records differs and cannot_tell as not passing, with the findings", async () => {
    for (const result of ["differs", "cannot_tell"] as const) {
      const { f, v, visual } = await setup();
      const run = await v.visualRun();
      expect(await visual.recordAnswer(run.id, answer(result))).toMatchObject({
        recorded: true,
        pass: false,
        outcome: result,
      });
      const [row] = await f.store.listEvidence({
        nodeId: v.nodeId,
        kind: "visual_comparison",
      });
      expect(row?.payload).toMatchObject({
        pass: false,
        components: [{ findings: [{ what: "The button is red, not blue." }] }],
      });
    }
  });

  it("refuses an answer that breaks the schema or the rules, and records nothing", async () => {
    const { f, v, visual } = await setup();
    const run = await v.visualRun();
    expect(await visual.recordAnswer(run.id, { components: "all fine" })).toMatchObject(
      {
        recorded: false,
        reason: "invalid",
      },
    );
    expect(await visual.recordAnswer(run.id, { components: [] })).toMatchObject({
      recorded: false,
      reason: "invalid",
      problem: "the answer leaves out a compared pair",
    });
    expect(
      await f.store.listEvidence({ nodeId: v.nodeId, kind: "visual_comparison" }),
    ).toEqual([]);
  });

  it("refuses a run on the designer's model (D-158) and a run that is not a visual one", async () => {
    const { f, v, visual } = await setup();
    const same = await v.visualRun(v.designerRun.model);
    expect(await visual.recordAnswer(same.id, answer("match"))).toEqual({
      recorded: false,
      reason: "not_independent",
    });
    const review = await f.run(v.nodeId, "qa", 1, { headSha: HEAD, prNumber: 7 });
    expect(await visual.recordAnswer(review.id, answer("match"))).toEqual({
      recorded: false,
      reason: "not_a_visual_run",
    });
    expect(
      await f.store.listEvidence({ nodeId: v.nodeId, kind: "visual_comparison" }),
    ).toEqual([]);
  });

  it("writes nothing in dry run", async () => {
    const { f, v, visual } = await setup();
    await f.setting("dry_run", true);
    const run = await v.visualRun();
    expect(await visual.recordAnswer(run.id, answer("match"))).toEqual({
      recorded: false,
      reason: "dry_run",
    });
  });

  it("gives the merge guard its passing visual comparison on the head, and a not-passing one blocks it", async () => {
    for (const [result, detail] of [
      ["match", /no QA verdict on head/],
      ["cannot_tell", /visual comparison failed on head/],
    ] as const) {
      const { f, v, visual } = await setup();
      await f.evidence(
        v.nodeId,
        "ci_run",
        { conclusion: "success", pr: 7, changedPaths: HEAD_CHANGED_PATHS },
        { commitSha: HEAD },
      );
      await f.evidence(v.nodeId, "preview_check", { pass: true }, { commitSha: HEAD });
      const run = await v.visualRun();
      await visual.recordAnswer(run.id, answer(result));
      const node = await f.store.getNode(v.nodeId);
      if (!node) throw new Error("no node");
      const check = await qaVerdictIndependentOnHead({ store: f.store, node } as never);
      expect(check.pass).toBe(false);
      expect(check.detail).toMatch(detail);
    }
  });
});

describe("a comparison that does not pass, as the guards read it (D-252)", () => {
  async function recorded(results: ("match" | "differs" | "cannot_tell")[]) {
    const { f, v, visual } = await setup();
    await f.evidence(
      v.nodeId,
      "ci_run",
      { conclusion: "success", pr: 7, changedPaths: HEAD_CHANGED_PATHS },
      { commitSha: HEAD },
    );
    for (const result of results) {
      const run = await v.visualRun();
      await visual.recordAnswer(run.id, answer(result));
      await f.store.endRun(run.id, {
        endedAt: f.clock.now(),
        outcome: "success",
        turns: 1,
        minutes: 1,
        costUsd: null,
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
    const node = await f.store.getNode(v.nodeId);
    if (!node) throw new Error("no node");
    return { f, v, ctx: { store: f.store, node } as never };
  }

  it("differs with findings passes QA's fail guard and fails the head for a done report, like a fail verdict", async () => {
    const { ctx } = await recorded(["differs"]);
    expect(await qaFailedWithFindings(ctx)).toMatchObject({
      pass: true,
      detail: `the visual comparison differs on head ${HEAD}: 1 finding(s)`,
    });
    expect(await noFailedQaVerdictOnHead(ctx)).toMatchObject({ pass: false });
  });

  it("match and cannot_tell do not pass QA's fail guard", async () => {
    for (const result of ["match", "cannot_tell"] as const) {
      const { ctx } = await recorded([result]);
      expect((await qaFailedWithFindings(ctx)).pass, result).toBe(false);
      expect((await noFailedQaVerdictOnHead(ctx)).pass, result).toBe(true);
    }
  });

  it("is read only on the design track", async () => {
    const { f, v } = await recorded(["differs"]);
    const node = await f.store.getNode(v.nodeId);
    const code = { store: f.store, node: { ...node, track: "code" } } as never;
    expect((await qaFailedWithFindings(code)).pass).toBe(false);
    expect((await noFailedQaVerdictOnHead(code)).pass).toBe(true);
  });

  it("the first cannot_tell makes one more run due, the second none, and neither meets the escalation trigger (D-550)", async () => {
    const once = await recorded(["cannot_tell"]);
    expect(await visualRerunCheck(once.f.store, once.v.nodeId)).toEqual({
      due: true,
      nodeId: once.v.nodeId,
      headSha: HEAD,
      prNumber: 7,
    });
    expect((await escalationTriggerMet(once.ctx)).pass).toBe(false);

    const twice = await recorded(["cannot_tell", "cannot_tell"]);
    expect(await visualRerunCheck(twice.f.store, twice.v.nodeId)).toMatchObject({
      due: false,
      reason: "attempts_used",
    });
    // `escalation_trigger_met` no longer reads `cannot_tell` (ADR 0120 slice 5b).
    expect((await escalationTriggerMet(twice.ctx)).pass).toBe(false);
  });

  it("no more run is due after a match or a differs, or while a run on the item is active", async () => {
    for (const result of ["match", "differs"] as const) {
      const { f, v } = await recorded([result]);
      expect(await visualRerunCheck(f.store, v.nodeId)).toMatchObject({
        due: false,
        reason: "not_due",
      });
    }
    const { f, v } = await recorded(["cannot_tell"]);
    await f.run(v.nodeId, "qa", 0, { headSha: HEAD, prNumber: 7 });
    expect(await visualRerunCheck(f.store, v.nodeId)).toMatchObject({
      due: false,
      reason: "active_run",
    });
  });
});

describe("the images' labels, read back as the compared pairs (D-524)", () => {
  it("reads each pair once, in order, from the approved option's label, whatever the variant holds", () => {
    const pairs = [
      { component: "status-button", variant: "Default" },
      { component: "a1", variant: "Large v2.0_dark - hover" },
    ];
    const labels = pairs.flatMap((pair, i) => visualImageLabels(2 * i + 1, pair));
    expect(labels[2]).toBe(
      "Image 3: the approved option, component a1, variant Large v2.0_dark - hover",
    );
    expect(visualPairsFromLabels(labels)).toEqual(pairs);
  });

  it("finds no pair in labels of any other form", () => {
    expect(
      visualPairsFromLabels([
        "Image 1: the approved option",
        "Image 2: the built component at the head commit, component status-button, variant Default",
        "Image 3: the approved option, component Status-Button, variant Default",
        "the approved option, component status-button, variant Default",
      ]),
    ).toEqual([]);
  });
});

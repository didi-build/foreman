// Unit seam: what is left of the visual comparison's module since ADR 0120 slice 6a (D-551) on
// the memory store with the real machine-2 contracts: the manifest check, the raster fingerprint,
// Didi's approved option, the option markers, and how the guards read a `visual_comparison` on
// the head (D-252). The runner's screen lock writes that record today (./screen-lock.test.ts);
// the rows here are written directly, as the lock and the earlier visual run left them.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { decodePng, encodePng } from "../src/adapters/screenshots/png.ts";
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
import type { Json } from "../src/core/store.ts";
import {
  approvedOption,
  approvedOptionRecord,
  readScreenshotManifest,
  OPTION_MARKERS,
  regionFromMarker,
} from "../src/core/visual-comparison.ts";
import { solidRaster } from "../src/core/visual-diff.ts";
import { createReconcileFixture, HEAD } from "./reconcile-fixture.ts";
import {
  HEAD_CHANGED_PATHS,
  OPTION_COMMIT,
  OPTION_PATH,
  setupVisual,
} from "./visual-fixture.ts";

async function setup() {
  const f = await createReconcileFixture();
  await f.setting("dry_run", false);
  const v = await setupVisual(f);
  return { f, v };
}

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

describe("the option markers", () => {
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
});

describe("a visual comparison on the head, as the guards read it (D-252)", () => {
  type Result = "match" | "differs" | "cannot_tell";
  /** One row per result, newest last, on the head; `cannot_tell` only in rows from before D-550. */
  async function recorded(results: Result[]) {
    const { f, v } = await setup();
    await f.evidence(
      v.nodeId,
      "ci_run",
      { conclusion: "success", pr: 7, changedPaths: HEAD_CHANGED_PATHS },
      { commitSha: HEAD },
    );
    for (const result of results) {
      const payload: Json = {
        pass: result === "match",
        outcome: result,
        option: "a",
        components: [
          {
            component: "example-button",
            variant: "Primary",
            result,
            findings:
              result === "differs"
                ? [{ what: "The button is red, not blue.", specLine: "" }]
                : [],
          },
        ],
      };
      await f.evidence(v.nodeId, "visual_comparison", payload, { commitSha: HEAD });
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

  it("match and an old cannot_tell do not pass QA's fail guard, and neither meets the escalation trigger", async () => {
    for (const result of ["match", "cannot_tell"] as const) {
      const { ctx } = await recorded([result]);
      expect((await qaFailedWithFindings(ctx)).pass, result).toBe(false);
      expect((await noFailedQaVerdictOnHead(ctx)).pass, result).toBe(true);
    }
    // `escalation_trigger_met` does not read `cannot_tell` (ADR 0120 slice 5b, D-550).
    const twice = await recorded(["cannot_tell", "cannot_tell"]);
    expect((await escalationTriggerMet(twice.ctx)).pass).toBe(false);
  });

  it("is read only on the design track", async () => {
    const { f, v } = await recorded(["differs"]);
    const node = await f.store.getNode(v.nodeId);
    const code = { store: f.store, node: { ...node, track: "code" } } as never;
    expect((await qaFailedWithFindings(code)).pass).toBe(false);
    expect((await noFailedQaVerdictOnHead(code)).pass).toBe(true);
  });

  it("gives the merge guard its passing visual comparison on the head, and a not-passing one blocks it", async () => {
    for (const [result, detail] of [
      ["match", /no QA verdict on head/],
      ["cannot_tell", /visual comparison failed on head/],
    ] as const) {
      const { f, v, ctx } = await recorded([result]);
      await f.evidence(v.nodeId, "preview_check", { pass: true }, { commitSha: HEAD });
      const check = await qaVerdictIndependentOnHead(ctx);
      expect(check.pass).toBe(false);
      expect(check.detail).toMatch(detail);
    }
  });
});

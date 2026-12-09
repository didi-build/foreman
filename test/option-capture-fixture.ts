// Test support for option capture (O-88): a design item In design exploration on the reconcile
// fixture, its Designer run ended `success`, CI's run at the PR head with the PR's changed paths
// (the item's option folders, so the screenshot pipeline check of D-279 trusts it), and a helper
// that puts CI's `options` bundle at a commit in a fake port, with one more option of another
// feature next to the item's. Option `a` is the page the visual comparison fixture uses (a blue
// button marked as `example-button`), so a comparison can be planned from what capture records.
// Another helper puts CI's `screens` bundle (manifest version 2, ADR 0120): option screens of the
// item's feature, a screen under `screens/` and another feature's option screen. Synthetic images
// and a made-up renderer only.
import { createHash } from "node:crypto";

import {
  createFakeScreenshotBundles,
  type FakeScreenshotBundles,
} from "../src/adapters/screenshots/fake.ts";
import { encodePng } from "../src/adapters/screenshots/png.ts";
import type { Renderer, ScreenShot } from "../src/core/screenshot-manifest.ts";
import type { Run } from "../src/core/store.ts";
import type { OptionShot } from "../src/core/visual-comparison.ts";
import { paintBox, solidRaster, type Raster } from "../src/core/visual-diff.ts";
import { HEAD, REPO, type ReconcileFixture } from "./reconcile-fixture.ts";

/** The item's feature folder, as the visual comparison fixture names it. */
export const FEATURE = "design/gallery/example-button";
/** Another feature's option folder, which capture ignores. */
export const OTHER_OPTION_PATH = "design/gallery/other-feature/options/c";
/** The feature part of the item's screen ids (`<feature>/<screen>`). */
export const SCREEN_FEATURE = "example-button";
/** The made-up renderer the fixture's `screens` manifest names (ADR 0120 section 6.2). */
export const SCREENS_RENDERER: Renderer = {
  image: `mcr.microsoft.com/playwright:v1.65.1-noble@sha256:${"1".repeat(64)}`,
  browser: "159.0.8154.6",
};
/** The screens each option has in the fixture's `screens` bundle: option `a` has two. */
export const optionScreens = (option: string): string[] =>
  option === "a" ? ["home", "settings"] : ["home"];

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Option `a`: a 300x200 page with a blue button at (40, 50), marked as `example-button`. */
function pageA(): Uint8Array {
  return encodePng(
    paintBox(
      paintBox(
        solidRaster(300, 200, [255, 255, 255, 255]),
        { x: 40, y: 50, width: 80, height: 30 },
        [20, 60, 200, 255],
      ),
      { x: 50, y: 62, width: 40, height: 6 },
      [30, 30, 30, 255],
    ),
  );
}

/** Any other option: a plain page of its own colour. */
const plainPage = (i: number): Uint8Array =>
  encodePng(solidRaster(120, 80, [40 + i * 20, 120, 160, 255]));

/** The `i`th screen render: a phone-width page of its own height, with a bar of its own colour. */
export const screenRaster = (i: number): Raster =>
  paintBox(
    solidRaster(375, 600 + i * 20, [250, 250, 250, 255]),
    { x: 16, y: 24 + i * 4, width: 343, height: 48 },
    [20 + i * 30, 80, 200 - i * 10, 255],
  );

export interface CaptureSetup {
  screenshots: FakeScreenshotBundles;
  nodeId: string;
  designerRun: Run;
  /** The PNG bytes of each option page of the item's feature, by name. */
  pages: Map<string, Uint8Array>;
  /**
   * Puts CI's `options` bundle at a commit (the head unless given), with the item's options of
   * these names and, unless `other` is false, another feature's option.
   */
  putOptions(names: string[], extra?: { sha?: string; other?: boolean }): void;
  /** Records CI's run at a commit with the PR's changed paths: these option folders' pages. */
  ciAt(sha: string, names: string[], extraPaths?: string[]): Promise<string>;
  /** The decoded pixels of each screen render in the `screens` bundles put, by its file. */
  screenRasters: Map<string, Raster>;
  /**
   * Puts CI's `screens` bundle at a commit (the head unless given): each of these options of the
   * item's feature with its screens (`optionScreens`) at the `phone` render, a screen under
   * `screens/` and, unless `other` is false, another feature's option screen. The manifest names
   * `SCREENS_RENDERER` unless `renderer` is false.
   */
  putScreens(
    names: string[],
    extra?: { sha?: string; other?: boolean; renderer?: boolean },
  ): void;
}

export async function setupCapture(
  f: ReconcileFixture,
  options: {
    names?: string[];
    screenshots?: FakeScreenshotBundles;
    /** Puts the bundle at the head now (true unless given). */
    bundle?: boolean;
    designerRun?: Partial<Run>;
  } = {},
): Promise<CaptureSetup> {
  const names = options.names ?? ["a", "b"];
  const screenshots = options.screenshots ?? createFakeScreenshotBundles();
  const node = await f.node("in_design_exploration", {
    track: "design",
    ownerRole: "designer",
    title: "Example button",
  });
  const designerRun = await f.run(node.id, "designer", 30, {
    endedAt: f.clock.now(),
    outcome: "success",
    ...(options.designerRun ?? {}),
  });
  const pages = new Map<string, Uint8Array>();

  function putOptions(
    optionNames: string[],
    extra: { sha?: string; other?: boolean } = {},
  ) {
    const sha = extra.sha ?? HEAD;
    const files = new Map<string, Uint8Array>();
    const shots: OptionShot[] = optionNames.map((option, i) => {
      const png = option === "a" ? pageA() : plainPage(i);
      pages.set(option, png);
      const file = `pages/${FEATURE}/options/${option}.png`;
      files.set(file, png);
      return {
        option,
        path: `${FEATURE}/options/${option}`,
        file,
        sha256: sha256(png),
        width: option === "a" ? 300 : 120,
        height: option === "a" ? 200 : 80,
        regions:
          option === "a"
            ? [
                {
                  component: "example-button",
                  variant: null,
                  x: 30,
                  y: 40,
                  width: 100,
                  height: 50,
                },
              ]
            : [],
      };
    });
    if (extra.other !== false) {
      const png = plainPage(9);
      const file = `pages/${OTHER_OPTION_PATH}.png`;
      files.set(file, png);
      shots.push({
        option: "c",
        path: OTHER_OPTION_PATH,
        file,
        sha256: sha256(png),
        width: 120,
        height: 80,
        regions: [],
      });
    }
    screenshots.put(REPO, sha, "options", {
      manifest: { foremanScreenshots: 1, kind: "options", commit: sha, options: shots },
      files,
    });
  }

  const screenRasters = new Map<string, Raster>();
  function putScreens(
    optionNames: string[],
    extra: { sha?: string; other?: boolean; renderer?: boolean } = {},
  ) {
    const sha = extra.sha ?? HEAD;
    const files = new Map<string, Uint8Array>();
    const screens: ScreenShot[] = [];
    const add = (folder: string, screen: string, option: ScreenShot["option"]) => {
      const raster = screenRaster(screens.length);
      const png = encodePng(raster);
      const file = `${folder}/${screen.slice(screen.indexOf("/") + 1)}/phone.png`;
      files.set(file, png);
      screenRasters.set(file, raster);
      screens.push({
        screen,
        render: "phone",
        option,
        file,
        sha256: sha256(png),
        width: raster.width,
        height: raster.height,
      });
    };
    add("screens/example", "example/welcome", null);
    for (const name of optionNames) {
      const path = `${FEATURE}/options/${name}`;
      for (const screen of optionScreens(name)) {
        add(`${path}/screens`, `${SCREEN_FEATURE}/${screen}`, { name, path });
      }
    }
    if (extra.other !== false) {
      add(`${OTHER_OPTION_PATH}/screens`, "other-feature/home", {
        name: "c",
        path: OTHER_OPTION_PATH,
      });
    }
    screenshots.put(REPO, sha, "screens", {
      manifest: {
        foremanScreenshots: 2,
        kind: "screens",
        commit: sha,
        ...(extra.renderer === false ? {} : { renderer: SCREENS_RENDERER }),
        screens,
      },
      files,
    });
  }

  const ciAt = (sha: string, optionNames: string[], extraPaths: string[] = []) =>
    f.evidence(
      node.id,
      "ci_run",
      {
        conclusion: "success",
        pr: 7,
        changedPaths: [
          ...optionNames.map((o) => `${FEATURE}/options/${o}/index.html`),
          ...extraPaths,
        ],
      },
      { commitSha: sha },
    );

  await ciAt(HEAD, names);
  if (options.bundle !== false) putOptions(names);
  return {
    screenshots,
    nodeId: node.id,
    designerRun,
    pages,
    putOptions,
    ciAt,
    screenRasters,
    putScreens,
  };
}

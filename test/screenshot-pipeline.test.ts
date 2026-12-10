// Seam: unit, on the memory store with the real guards and bot files and a fake screenshot port.
// D-279 (settles N-72): CI's screenshot bundles from a pull request that changes the screenshot
// pipeline are never read. The Council's visual call refuses to start with a fixed reason, and the
// merge guard names the reason, so the item stays In QA review and nothing passing is recorded. A
// PR that changes only a design item's usual files is read as before, and a commit whose changed
// paths are not recorded refuses (fails closed).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { createCouncil } from "../src/core/council.ts";
import { qaVerdictIndependentOnHead } from "../src/core/guards/review.ts";
import {
  isScreenshotPipelinePath,
  pipelineCheckOf,
  SCREENSHOT_PIPELINE_PATHS,
  SCREENSHOT_PIPELINE_REASON,
} from "../src/core/screenshot-pipeline.ts";
import { visualCallTopic } from "../src/core/visual-call.ts";
import { createReconcileFixture, HEAD, REPO } from "./reconcile-fixture.ts";
import { CALL_OPTION_COMMIT, setupVisualCall } from "./visual-call-fixture.ts";
import { HEAD_CHANGED_PATHS, setupVisual } from "./visual-fixture.ts";

/** One changed file for each listed entry: the file itself, or a file under a listed folder. */
const PIPELINE_FILES = SCREENSHOT_PIPELINE_PATHS.map((entry) =>
  entry.endsWith("/") ? `${entry}some/file.ts` : entry,
);

/** A design item's usual files: never pipeline paths. */
const DESIGN_FILES = [
  "components/example-button/ExampleButton.tsx",
  "components/example-button/example-button.css",
  "design/gallery/example-button/spec.md",
  "design/gallery/example-button/options/a/index.html",
  "design/gallery/chat/options/calm/screens/thread.screen.tsx",
  "screens/chat/thread.screen.tsx",
  "gallery/registry.ts",
];

/** A project's app code under `src/`, which the render step never loads (D-544). */
const APP_FILES = ["src/worker/index.ts", "src/app/main.tsx", "src/core/greet.ts"];

/**
 * Every repository file the render step loads, starting from its script and following relative
 * imports (`import ... from "./x.ts"`, `export ... from`, side-effect imports), so a new import
 * the list misses fails here rather than being trusted silently.
 */
function renderStepFiles(): string[] {
  const root = process.cwd();
  const seen = new Set<string>();
  const queue = [join(root, "scripts/render-screenshots.ts")];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(
      /(?:^|\n)\s*(?:import|export)\b[^;]*?["'](\.{1,2}\/[^"']+)["']/g,
    )) {
      const target = join(dirname(file), match[1] as string);
      const found = [
        target,
        target.replace(/\.js$/, ".ts"),
        target.replace(/\.js$/, ".tsx"),
      ].find((candidate) => existsSync(candidate));
      expect(found, `${relative(root, file)} imports ${match[1]}`).toBeDefined();
      queue.push(found as string);
    }
  }
  return [...seen].map((file) => relative(root, file)).sort();
}

async function setup() {
  const f = await createReconcileFixture();
  await f.setting("dry_run", false);
  const v = await setupVisual(f);
  const ci = (changedPaths: string[] | undefined, commitSha = HEAD) =>
    f.evidence(
      v.nodeId,
      "ci_run",
      { conclusion: "success", pr: 7, ...(changedPaths ? { changedPaths } : {}) },
      { commitSha },
    );
  const comparisons = () =>
    f.store.listEvidence({ nodeId: v.nodeId, kind: "visual_comparison" });
  return { f, v, ci, comparisons };
}

describe("the screenshot pipeline's paths (D-279)", () => {
  it("lists the render workflow, scripts and gallery render mode, and never a design item's files", () => {
    for (const path of [
      ".github/workflows/screenshots.yml",
      "scripts/render-screenshots.ts",
      "scripts/lib/screenshot-bundle.ts",
      "gallery/shot-mode.ts",
      "gallery/GalleryShot.tsx",
      "gallery/App.tsx",
      "gallery/screens.ts",
      "src/core/screenshot-manifest.ts",
      "src/core/visual-diff.ts",
      "src/adapters/screenshots/png.ts",
    ]) {
      expect(isScreenshotPipelinePath(path), path).toBe(true);
    }
    for (const path of [
      ...DESIGN_FILES,
      ...APP_FILES,
      "components/x.tsx",
      "design/a/b/spec.md",
    ]) {
      expect(isScreenshotPipelinePath(path), path).toBe(false);
    }
    // A folder entry covers what is under it, and a file entry only that file.
    expect(isScreenshotPipelinePath(".github/workflows/other.yml")).toBe(true);
    expect(isScreenshotPipelinePath("scripts/render-screenshots.ts.bak")).toBe(false);
    expect(isScreenshotPipelinePath("gallery/App.tsx/x")).toBe(false);
  });

  it("lists every repository file the render step loads, so none of its code is trusted unlisted (D-544)", () => {
    const files = renderStepFiles();
    // The script, its plain parts, the render mode's constants and the kit's copies of the
    // runner's code; the walk itself is checked by naming what it must find.
    expect(files).toEqual(
      expect.arrayContaining([
        "scripts/render-screenshots.ts",
        "scripts/lib/screenshot-bundle.ts",
        "gallery/shot-mode.ts",
        "src/core/screenshot-manifest.ts",
        "src/adapters/screenshots/png.ts",
      ]),
    );
    for (const file of files) {
      expect(isScreenshotPipelinePath(file), file).toBe(true);
    }
  });

  it("fails closed when the changed paths are not recorded", () => {
    expect(pipelineCheckOf(undefined)).toEqual({
      trusted: false,
      reason: "changed_paths_unknown",
    });
    expect(pipelineCheckOf([])).toEqual({ trusted: true });
  });
});

describe("the merge guard on a PR that changes the screenshot pipeline (D-279)", () => {
  it("names the reason, records no visual comparison and leaves the item In QA review", async () => {
    const { f, v, ci, comparisons } = await setup();
    await ci([...HEAD_CHANGED_PATHS, ".github/workflows/screenshots.yml"]);
    expect(await comparisons()).toEqual([]);
    await f.evidence(v.nodeId, "preview_check", { pass: true }, { commitSha: HEAD });
    const node = await f.store.getNode(v.nodeId);
    const check = await qaVerdictIndependentOnHead({ store: f.store, node } as never);
    expect(check.pass).toBe(false);
    expect(check.detail).toBe(
      `no visual comparison on head ${HEAD}: ${SCREENSHOT_PIPELINE_REASON}`,
    );
    // The item is not sent anywhere: it stays In QA review.
    expect((await f.store.getNode(v.nodeId))?.state).toBe("in_qa_review");
  });

  it("leaves the merge guard's detail as before on a PR that does not change the pipeline", async () => {
    const { f, v } = await setup();
    await f.evidence(v.nodeId, "preview_check", { pass: true }, { commitSha: HEAD });
    const node = await f.store.getNode(v.nodeId);
    const check = await qaVerdictIndependentOnHead({ store: f.store, node } as never);
    expect(check.detail).toBe(`no visual comparison on head ${HEAD}`);
  });
});

describe("the Council's visual call on options from such a PR (D-279)", () => {
  async function callSetup() {
    const f = await createReconcileFixture();
    await f.setting("dry_run", false);
    const v = await setupVisualCall(f);
    const council = createCouncil({ ...f.deps, screenshots: v.screenshots });
    const ci = (changedPaths: string[] | undefined) =>
      f.evidence(
        v.nodeId,
        "ci_run",
        { conclusion: "success", pr: 7, ...(changedPaths ? { changedPaths } : {}) },
        { commitSha: CALL_OPTION_COMMIT },
      );
    return { f, v, council, ci, topic: visualCallTopic(v.nodeId) };
  }

  it("refuses each listed path at the capture commit, reading no bundle and recording nothing", async () => {
    for (const path of PIPELINE_FILES) {
      const { f, v, council, ci, topic } = await callSetup();
      await ci(["design/gallery/example-button/options/a/index.html", path]);
      expect(await council.taskFor(topic), path).toMatchObject({
        refused: "screenshot_pipeline_changed",
      });
      expect(v.screenshots.reads, path).toEqual([]);
      expect(
        (await f.store.listDecisionsForNode(v.nodeId)).filter(
          (d) => d.kind === "council_decision",
        ),
      ).toEqual([]);
    }
  });

  it("starts as before on options from a PR that changes only design files, and refuses with no changed paths", async () => {
    const ok = await callSetup();
    await ok.ci(DESIGN_FILES);
    expect(await ok.council.taskFor(ok.topic)).toMatchObject({
      taskType: "council:visual",
    });
    expect(ok.v.screenshots.reads).toEqual([`${REPO}@${CALL_OPTION_COMMIT}:options`]);
    const missing = await callSetup();
    await missing.ci(undefined);
    expect(await missing.council.taskFor(missing.topic)).toMatchObject({
      refused: "changed_paths_unknown",
    });
  });
});

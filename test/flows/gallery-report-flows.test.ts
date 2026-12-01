// Seam: the gallery report (src/core/gallery-report.ts, D-504) and its reconcile backstop
// (flows/lib/gallery-reports.ts), with fake adapters on the memory store and the real machine-2
// contracts and guards. What CI's gallery bundle holds at a design item's head becomes the
// `test_report` the build step's guard `spec_components_exist` reads, once per head, and the
// backstop then takes the item's advance into In QA review.
import { describe, expect, it } from "vitest";

import { galleryReportBackstop } from "../../flows/lib/gallery-reports.ts";
import { createGalleryReports } from "../../src/core/gallery-report.ts";
import { createLibrary } from "../../src/core/library.ts";
import { REPO } from "../reconcile-fixture.ts";
import { createFlowFixture, HEAD, type FlowFixture } from "./flow-fixture.ts";

const SPEC_PATH = "design/gallery/how-it-works/spec.md";

/** A gallery bundle at `commit` whose shots are these entries. */
function galleryBundle(commit: string, components: string[]) {
  return {
    manifest: {
      foremanScreenshots: 1,
      kind: "gallery",
      commit,
      shots: components.map((component, i) => ({
        component,
        variant: `V${i}`,
        file: `gallery/${component}--v${i}.png`,
        sha256: "a".repeat(64),
        width: 120,
        height: 60,
        specPath: SPEC_PATH,
      })),
      specs: [{ path: SPEC_PATH, file: "specs/spec.md", sha256: "b".repeat(64) }],
    },
    files: new Map<string, Uint8Array>(),
  };
}

/** A design item in Building components whose spec lists `how-it-works`, CI green on HEAD. */
async function building(changedPaths = ["components/how-it-works/index.tsx"]) {
  const f = await createFlowFixture();
  await f.live();
  const node = await f.node("building_components", {
    track: "design",
    ownerRole: "designer",
  });
  await f.evidence(
    node.id,
    "spec_paths",
    {
      paths: [SPEC_PATH],
      components: ["how-it-works"],
      commits: [{ sha: "3".repeat(40), author: "designer@foreman.invalid" }],
      newFeatures: [],
      newFlows: [],
    },
    { commitSha: "3".repeat(40) },
  );
  await f.evidence(
    node.id,
    "ci_run",
    { conclusion: "success", pr: 8, changedPaths },
    { commitSha: HEAD },
  );
  await f.evidence(node.id, "docs_note", { impact: "none" });
  return { f, node, reports: createGalleryReports(f.deps) };
}

async function componentsGuard(f: FlowFixture, nodeId: string) {
  const check = await createLibrary(f.deps).checkTransition({
    nodeId,
    toState: "in_qa_review",
    trigger: { kind: "reconcile", ref: null },
    actor: { kind: "runner", id: "test" },
  });
  return check.guardReport.find((g) => g.name === "spec_components_exist");
}

describe("the gallery report (flow: fake adapters, D-504)", () => {
  it("records the gallery's components at the head, once, and the build step's guard then reads them", async () => {
    const { f, node, reports } = await building();
    f.screenshots.put(
      REPO,
      HEAD,
      "gallery",
      galleryBundle(HEAD, ["how-it-works", "how-it-works", "footer"]),
    );
    expect((await componentsGuard(f, node.id))?.pass).toBe(false);
    expect(await reports.due(node.id)).toBe(true);
    expect(await reports.record(node.id)).toMatchObject({
      step: "recorded",
      headSha: HEAD,
    });
    expect(
      await f.store.listEvidence({ nodeId: node.id, kind: "test_report" }),
    ).toMatchObject([
      {
        commitSha: HEAD,
        recordedBy: "runner",
        ref: `runner:gallery_report:${HEAD}`,
        payload: {
          suite: "gallery",
          pass: true,
          galleryComponents: ["footer", "how-it-works"],
        },
      },
    ]);
    expect((await componentsGuard(f, node.id))?.pass).toBe(true);
    expect(await reports.due(node.id)).toBe(false);
    expect(await reports.record(node.id)).toEqual({
      nodeId: node.id,
      step: "already_recorded",
    });
  });

  it("fails the guard when the gallery lacks a component the spec lists", async () => {
    const { f, node, reports } = await building();
    f.screenshots.put(REPO, HEAD, "gallery", galleryBundle(HEAD, ["footer"]));
    await reports.record(node.id);
    expect(await componentsGuard(f, node.id)).toMatchObject({
      pass: false,
      detail: "missing components: how-it-works",
    });
  });

  it("waits for a bundle not there yet, and records nothing", async () => {
    const { f, node, reports } = await building();
    expect(await reports.record(node.id)).toEqual({
      nodeId: node.id,
      step: "bundle_missing",
    });
    expect(
      await f.store.listEvidence({ nodeId: node.id, kind: "test_report" }),
    ).toEqual([]);
  });

  it("never reads a bundle from a pull request that changes the screenshot pipeline (D-279)", async () => {
    const { f, node, reports } = await building(["gallery/App.tsx"]);
    f.screenshots.put(REPO, HEAD, "gallery", galleryBundle(HEAD, ["how-it-works"]));
    expect(await reports.record(node.id)).toEqual({
      nodeId: node.id,
      step: "untrusted",
    });
    expect(f.screenshots.reads).toEqual([]);
  });

  it("refuses a bundle whose manifest is for another commit", async () => {
    const { f, node, reports } = await building();
    f.screenshots.put(
      REPO,
      HEAD,
      "gallery",
      galleryBundle("9".repeat(40), ["how-it-works"]),
    );
    expect(await reports.record(node.id)).toEqual({
      nodeId: node.id,
      step: "bundle_invalid",
    });
  });

  it("is not due for an item in another state", async () => {
    const f = await createFlowFixture();
    const node = await f.node("writing_spec", {
      track: "design",
      ownerRole: "designer",
    });
    expect(await createGalleryReports(f.deps).record(node.id)).toEqual({
      nodeId: node.id,
      step: "not_building",
    });
  });
});

describe("the gallery report backstop in the reconcile flow (flow: fake adapters, D-504)", () => {
  it("records the report and takes the item's advance into In QA review at once", async () => {
    const { f, node } = await building();
    f.screenshots.put(REPO, HEAD, "gallery", galleryBundle(HEAD, ["how-it-works"]));
    const steps = await galleryReportBackstop(f.deps);
    expect(steps).toMatchObject([
      {
        report: { nodeId: node.id, step: "recorded" },
        advance: { outcome: "advanced" },
      },
    ]);
    expect((await f.store.getNode(node.id))?.state).toBe("in_qa_review");
    // Nothing more on the next pass: the item has moved on.
    expect(await galleryReportBackstop(f.deps)).toEqual([]);
  });
});

// Seam: the gallery report (src/core/gallery-report.ts, D-504) and its reconcile backstop
// (flows/lib/gallery-reports.ts), with fake adapters on the memory store and the real machine-2
// contracts and guards. Before ADR 0120 slice 5b CI's gallery bundle at a design item's head
// became the `test_report` the build step's guard `spec_components_exist` read. Since D-550 that
// guard and Building components are gone, so no state needs the report: it reads no bundle and
// records nothing, and the backstop does nothing. Slice 6 removes both.
import { describe, expect, it } from "vitest";

import { galleryReportBackstop } from "../../flows/lib/gallery-reports.ts";
import { createGalleryReports } from "../../src/core/gallery-report.ts";
import { REPO } from "../reconcile-fixture.ts";
import { createFlowFixture, HEAD } from "./flow-fixture.ts";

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

/** A design item in Finishing design whose spec lists `how-it-works`, CI green on HEAD. */
async function building(changedPaths = ["components/how-it-works/index.tsx"]) {
  const f = await createFlowFixture();
  await f.live();
  const node = await f.node("finishing_design", {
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

describe("the gallery report, inert since D-550 (flow: fake adapters, D-504)", () => {
  it("is not due, reads no bundle and records nothing in Finishing design, or in the old Building components", async () => {
    for (const state of ["finishing_design", "building_components"]) {
      const { f, node, reports } = await building();
      await f.store.changeNodeState(node.id, node.version, {
        state,
        substate: null,
        ownerRole: "designer",
        blockedReason: null,
        stateSince: f.clock.now(),
        updatedAt: f.clock.now(),
      });
      f.screenshots.put(REPO, HEAD, "gallery", galleryBundle(HEAD, ["how-it-works"]));
      expect(await reports.due(node.id), state).toBe(false);
      expect(await reports.record(node.id), state).toEqual({
        nodeId: node.id,
        step: "not_building",
      });
      expect(f.screenshots.reads, state).toEqual([]);
      expect(
        await f.store.listEvidence({ nodeId: node.id, kind: "test_report" }),
        state,
      ).toEqual([]);
    }
  });

  it("the reconcile backstop does nothing", async () => {
    const { f, node } = await building();
    f.screenshots.put(REPO, HEAD, "gallery", galleryBundle(HEAD, ["how-it-works"]));
    expect(await galleryReportBackstop(f.deps)).toEqual([]);
    expect((await f.store.getNode(node.id))?.state).toBe("finishing_design");
  });
});

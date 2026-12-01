// The runner's report of what the gallery built at a design item's head (D-504,
// contracts/machine-2/design.yaml). The move out of Building components into In QA review is
// guarded by `spec_components_exist`: every component the spec record lists (D-503) exists in the
// gallery build on the head commit, read from a `test_report` with `suite: "gallery"` and its
// `galleryComponents` (docs/guards.md). Nothing wrote one, so the build step could never pass.
//
// The source. CI renders the gallery at every pull request head and uploads it as the `gallery`
// bundle (scripts/render-screenshots.ts, D-242, D-500), each shot named by its gallery entry,
// the same name the spec record's components use (src/core/screenshot-manifest.ts). The runner
// reads that bundle at the head through the `ScreenshotBundles` port, with the manifest's own
// strict reader, and records the entries it holds: a gallery that rendered is a gallery that
// built (`pass: true`). A bundle from a pull request that changes the screenshot pipeline, or
// whose changed paths are not recorded, is never read (D-279, ./screenshot-pipeline.ts).
//
// When. For an item in a state whose move is guarded by `spec_components_exist` (Building
// components, from the contracts), at its head (the newest `ci_run`), once per head: after the
// ingest flow records CI's end on that head and before it asks for the advance
// (flows/lib/ingest-delivery.ts), and in the reconcile flow before its pass plans the advance,
// as the backstop. A bundle not there yet waits and records nothing. Plain logic over an injected
// store, contracts, clock, id source and screenshot port (D-162).
import type { Contracts } from "./contracts.ts";
import { latest, readTestReport } from "./guards/evidence.ts";
import type { Clock, IdSource } from "./library.ts";
import { screenshotPipelineAt } from "./screenshot-pipeline.ts";
import type { Json, Store } from "./store.ts";
import { readScreenshotManifest, type ScreenshotBundles } from "./visual-comparison.ts";

/** The guard whose move needs the gallery report (contracts/machine-2/design.yaml). */
export const GALLERY_GUARD = "spec_components_exist";

/** The `test_report` suite the guard reads. */
export const GALLERY_SUITE = "gallery";

const ACTOR = "runner";

export type GalleryReportStep =
  | { nodeId: string; step: "recorded"; evidenceId: string; headSha: string }
  | {
      nodeId: string;
      step:
        | "no_item"
        /** The item is in no state whose move needs the gallery report. */
        | "not_building"
        /** No `ci_run` names a head yet. */
        | "no_head"
        /** The head's gallery report is recorded already. */
        | "already_recorded"
        /** CI has not uploaded the head's gallery bundle (yet). */
        | "bundle_missing"
        /** The pull request changes the screenshot pipeline, or its paths are unknown (D-279). */
        | "untrusted"
        /** The bundle's manifest is not one the runner reads for that head. */
        | "bundle_invalid";
    };

export interface GalleryReportsOptions {
  store: Store;
  contracts: Contracts;
  clock: Clock;
  ids: IdSource;
  screenshots: ScreenshotBundles;
}

export function createGalleryReports(options: GalleryReportsOptions) {
  const { store, contracts, clock, ids, screenshots } = options;
  const buildingStates = new Set(
    contracts.transitions
      .filter((m) => !m.escalation && m.guards.includes(GALLERY_GUARD))
      .map((m) => m.from),
  );

  /** The item and its head when a report is due there, or why not. Reads only. */
  async function dueAt(
    nodeId: string,
  ): Promise<
    | { due: true; headSha: string; repo: string }
    | { due: false; step: Exclude<GalleryReportStep["step"], "recorded"> }
  > {
    const node = await store.getNode(nodeId);
    if (!node) return { due: false, step: "no_item" };
    if (!buildingStates.has(node.state)) return { due: false, step: "not_building" };
    const headSha = latest(
      await store.listEvidence({ nodeId, kind: "ci_run" }),
    )?.commitSha;
    const project = await store.getProject(node.projectId);
    if (!headSha || !project) return { due: false, step: "no_head" };
    const reports = await store.listEvidence({
      nodeId,
      kind: "test_report",
      commitSha: headSha,
    });
    if (reports.some((r) => readTestReport(r.payload)?.suite === GALLERY_SUITE)) {
      return { due: false, step: "already_recorded" };
    }
    return { due: true, headSha, repo: project.repo };
  }

  return {
    /** Items in a state whose move needs the gallery report: the ones the pass looks at. */
    async pending(): Promise<string[]> {
      const nodes = (
        await Promise.all(
          [...buildingStates].map((state) => store.listNodes({ state })),
        )
      ).flat();
      return nodes.map((n) => n.id);
    },

    /** Whether a report is due at the item's head now. Reads only. */
    async due(nodeId: string): Promise<boolean> {
      return (await dueAt(nodeId)).due;
    },

    /** Records what the gallery built at the item's head, or says why not. */
    async record(nodeId: string): Promise<GalleryReportStep> {
      const at = await dueAt(nodeId);
      if (!at.due) return { nodeId, step: at.step };
      const { headSha, repo } = at;
      if (!(await screenshotPipelineAt(store, nodeId, headSha)).trusted) {
        return { nodeId, step: "untrusted" };
      }
      const bundle = await screenshots.read(repo, headSha, "gallery");
      if (bundle === null) return { nodeId, step: "bundle_missing" };
      const read = readScreenshotManifest(bundle.manifest, headSha, "gallery");
      if ("problem" in read || read.manifest.kind !== "gallery") {
        return { nodeId, step: "bundle_invalid" };
      }
      const payload: { [key: string]: Json } = {
        suite: GALLERY_SUITE,
        pass: true,
        galleryComponents: [
          ...new Set(read.manifest.shots.map((s) => s.component)),
        ].sort(),
      };
      const evidenceId = ids.next();
      await store.insertEvidence({
        id: evidenceId,
        nodeId,
        runId: null,
        kind: "test_report",
        ref: `runner:gallery_report:${headSha}`,
        commitSha: headSha,
        payload,
        recordedBy: ACTOR,
        recordedAt: clock.now(),
        supersedesId: null,
      });
      return { nodeId, step: "recorded", evidenceId, headSha };
    },
  };
}

export type GalleryReports = ReturnType<typeof createGalleryReports>;

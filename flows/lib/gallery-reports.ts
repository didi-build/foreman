// The gallery report pass (D-504, src/core/gallery-report.ts): for each design item in Building
// components, the runner records what CI's gallery bundle holds at its head, once per head. The
// ingest flow takes the same step for one item after it records CI's end on that head
// (./ingest-delivery.ts), before it asks for the advance. The reconcile flow's live passes run
// this pass as the backstop for a delivery that never came or a step that failed, and take the
// advance of each item it recorded a report for at once (`advanceItem`, ./reconcile-steps.ts),
// since the pass planned its advances before the report existed. One item that throws is
// reported as `failed` and the others still run.
import {
  createGalleryReports,
  type GalleryReportStep,
} from "../../src/core/gallery-report.ts";
import type { FlowDeps } from "./compose.ts";
import { advanceItem, type AdvanceItemResult } from "./reconcile-steps.ts";

export type GalleryReportPassStep =
  GalleryReportStep | { nodeId: string; step: "failed" };

/** Records the gallery report due on each given item, or on every item in Building components. */
export async function galleryReportPass(
  deps: FlowDeps,
  nodeIds?: readonly string[],
): Promise<GalleryReportPassStep[]> {
  const reports = createGalleryReports(deps);
  const steps: GalleryReportPassStep[] = [];
  for (const nodeId of nodeIds ?? (await reports.pending())) {
    try {
      steps.push(await reports.record(nodeId));
    } catch {
      steps.push({ nodeId, step: "failed" });
    }
  }
  return steps;
}

/** One item's step in the backstop: its report, and the advance taken after a new one. */
export interface GalleryBackstopStep {
  report: GalleryReportPassStep;
  advance?: AdvanceItemResult | "failed";
}

/** The backstop in the reconcile flow's live passes: the reports due, then each one's advance. */
export async function galleryReportBackstop(
  deps: FlowDeps,
): Promise<GalleryBackstopStep[]> {
  const steps: GalleryBackstopStep[] = [];
  for (const report of await galleryReportPass(deps)) {
    if (report.step !== "recorded") {
      steps.push({ report });
      continue;
    }
    let advance: AdvanceItemResult | "failed";
    try {
      advance = await advanceItem(deps, report.nodeId);
    } catch {
      advance = "failed";
    }
    steps.push({ report, advance });
  }
  return steps;
}

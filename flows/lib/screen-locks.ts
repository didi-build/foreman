// The screen lock pass (ADR 0120 slice 4, D-546, src/core/screen-lock.ts): for each design item in
// a state whose move reads `visual_comparison` (In QA review, and Finishing design once slice 5b
// adds it), the runner checks CI's `screens` bundle at its head against the screens Didi approved
// and records the pixel-exact `visual_comparison`, once per head, with each fingerprint computed
// through the repository's PNG reader, as option capture's are (./option-capture.ts). An item
// whose approved option has no screens gets `no_locked_screens` and nothing else. The ingest flow
// takes the same step for one item after it records CI's end on that head, beside the gallery
// report and before the advance (./ingest-delivery.ts); the reconcile flow's live passes run this
// pass over every item in such a state as the backstop (./live-passes.ts). One item that throws
// is reported as `failed` and the others still run.
import { pngCodec } from "../../src/adapters/screenshots/png.ts";
import {
  createScreenLocks,
  type ScreenLockStep,
  type ScreenLocks,
} from "../../src/core/screen-lock.ts";
import type { FlowDeps } from "./compose.ts";

export type ScreenLockPassStep = ScreenLockStep | { nodeId: string; step: "failed" };

/** The screen lock with the repository's PNG reader, as the flows pass it to option capture. */
export const screenLocksOf = (deps: FlowDeps): ScreenLocks =>
  createScreenLocks({ ...deps, png: pngCodec });

/** Records the lock due on each given item, or on every item in a lock state. */
export async function screenLockPass(
  deps: FlowDeps,
  nodeIds?: readonly string[],
): Promise<ScreenLockPassStep[]> {
  const locks = screenLocksOf(deps);
  const steps: ScreenLockPassStep[] = [];
  for (const nodeId of nodeIds ?? (await locks.pending())) {
    try {
      steps.push(await locks.lock(nodeId));
    } catch {
      steps.push({ nodeId, step: "failed" });
    }
  }
  return steps;
}

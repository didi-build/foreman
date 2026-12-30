// The runner's step for Didi's taps on "Create project" (ADR 0139). The flow of the app's taps
// (../build-from-chat.ts) and the reconcile pass both call it. While Foreman is paused or in a dry
// run, the taps are kept.
import {
  createProjectTapRunner,
  type ProjectTapStep,
} from "../../src/core/project-taps.ts";
import type { FlowDeps } from "./compose.ts";
import { heldBy } from "./switches.ts";

export async function takeProjectTaps(deps: FlowDeps): Promise<ProjectTapStep[]> {
  if ((await heldBy(deps.store)) !== null) return [];
  return createProjectTapRunner({ ...deps, targets: deps.deployTargets }).pass();
}

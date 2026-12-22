// Starts what Didi tapped "Build it" on in the app (ADR 0129, D-598). The app's service starts it
// after each tap, with a Windmill token that can start nothing else. It takes every tap that waits,
// so one whose own start failed goes along. The reconcile pass does the same, as the safety net.
import { withFlowDeps } from "./lib/compose.ts";
import { takeThreadBuilds, type ThreadBuildsResult } from "./lib/thread-builds.ts";
import { windmillEnvironment } from "./lib/windmill.ts";

export type { ThreadBuildsResult };

export const run = takeThreadBuilds;

export async function main(): Promise<ThreadBuildsResult> {
  return withFlowDeps(windmillEnvironment(), run);
}

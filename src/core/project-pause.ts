// Pausing one project (ADR 0129 item 6). A paused project starts no agent run (./runs.ts) and merges
// nothing (./merge.ts). A run that is already going finishes and its result is recorded, moves
// included: a report asks for its move once, so a refused one would be lost. The reconcile pass takes
// up the rest after the pause. The kill switch stops everything and wins over it.
import type { Json, StoreOps } from "./store.ts";

/** The ids of the paused projects. */
export const PAUSED_PROJECTS_KEY = "paused_projects";

export const isPausedIn = (setting: Json | undefined, projectId: string): boolean =>
  Array.isArray(setting) && setting.includes(projectId);

export async function isProjectPaused(
  store: Pick<StoreOps, "getSetting">,
  projectId: string,
): Promise<boolean> {
  return isPausedIn((await store.getSetting(PAUSED_PROJECTS_KEY))?.value, projectId);
}

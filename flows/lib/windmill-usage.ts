// Windmill's own count of the month's executions: read for the alert (D-167) and saved for the
// app's Insights (D-615). Neither problem stops the pass, and each is reported.
import type { FlowDeps } from "./compose.ts";

/**
 * The count, or undefined when it could not be read. The flow passes the read, since only an entry
 * whose job token may read the count can call it (D-371).
 */
export async function readWindmillUsage(
  deps: Pick<FlowDeps, "store" | "ids" | "clock">,
  read: () => Promise<number>,
  problems: string[],
): Promise<number | undefined> {
  let monthExecutions: number;
  try {
    monthExecutions = await read();
  } catch {
    problems.push("the Windmill execution count could not be read: no alert check");
    return undefined;
  }
  try {
    await deps.store.insertWindmillUsage({
      id: deps.ids.next(),
      readAt: deps.clock.now(),
      monthExecutions,
    });
  } catch {
    problems.push("the Windmill execution count could not be saved for the app");
  }
  return monthExecutions;
}

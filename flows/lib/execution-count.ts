// The month's Windmill runs so far, for the reconcile pass's alert (D-167).
import type { FlowDeps } from "./compose.ts";

/** Undefined when Windmill does not say, which `problems` then names. */
export async function executionCount(
  deps: Pick<FlowDeps, "executionsThisMonth">,
  problems: string[],
): Promise<number | undefined> {
  try {
    return await deps.executionsThisMonth();
  } catch {
    problems.push("the Windmill execution count could not be read: no alert check");
    return undefined;
  }
}

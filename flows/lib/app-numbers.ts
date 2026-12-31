// What the flows store for the app. The daily check: its own numbers (ADR 0126) and the finished days of
// DeepInfra's bill (ADR 0132, D-623). Each says why it failed instead of throwing, since the check
// is Didi's page first.
import type { DailyCheck } from "../../src/core/daily-check.ts";
import { saveDailyReport } from "../../src/core/daily-report.ts";
import { saveHosting } from "../../src/core/hosting.ts";
import { saveModelBills } from "../../src/core/model-bills.ts";
import { saveProjectHealth } from "../../src/core/project-health.ts";
import type { FlowDeps } from "./compose.ts";

export interface AppNumbersSaved {
  /** Why the check's numbers could not be saved, or null when they were. */
  saveError: string | null;
  /** Why DeepInfra's bill could not be read and saved, or null when it was. */
  billError: string | null;
  /** Why DigitalOcean's bill and its servers' use could not be read and saved, or null. */
  hostingError: string | null;
}

export async function saveAppNumbers(
  deps: FlowDeps,
  check: DailyCheck,
): Promise<AppNumbersSaved> {
  return {
    saveError: await saveDailyReport(deps, check),
    billError: await saveModelBills(deps),
    hostingError: await saveHosting(deps),
  };
}

/**
 * What the reconcile pass stores: each project's health (D-662) and the servers' use. An agents'
 * server lives longer than the two hours between passes, so none is missed (D-672). Returns why
 * something could not be read.
 */
export async function saveAppReadings(deps: FlowDeps): Promise<string[]> {
  const problems = await saveProjectHealth(deps);
  const hostingError = await saveHosting(deps);
  return hostingError === null
    ? problems
    : [...problems, `the servers' use: ${hostingError}`];
}

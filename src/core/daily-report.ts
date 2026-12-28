// The numbers of a daily check that Foreman's app keeps and shows (ADR 0126, slice 3b).
//
// Only counts and one amount are kept. The check itself quotes titles, questions and Didi's own
// words, and the app's role may not read those (D-580), so none of its text is stored.
import type { DailyCheck } from "./daily-check.ts";
import type { IdSource } from "./library.ts";
import type { DailyReportRecord, StoreOps } from "./store.ts";

/**
 * The states in the order work passes through them, both tracks together. A move forward goes
 * from one of these to a later one, so an escalation, a cancel and a return are not counted.
 */
export const FORWARD_ORDER: readonly string[] = [
  "submitted",
  "interview",
  "council_planning",
  "needs_didi",
  "plan_accepted",
  "triage",
  "handed_off",
  "blocked",
  "ready_for_design_exploration",
  "ready_for_dev",
  "in_design_exploration",
  "in_development",
  "waiting_for_didi",
  "finishing_design",
  "in_qa_review",
  "verifying_on_staging",
  "done",
];

/** Where work stops, waits for a decision or leaves. Never a step forward. */
export const SIDE_STATES: readonly string[] = [
  "escalated_to_council",
  "escalated_to_didi",
  "cancelled",
  "rejected",
  "parked",
];

function isForward(from: string, to: string): boolean {
  const start = FORWARD_ORDER.indexOf(from);
  return start !== -1 && FORWARD_ORDER.indexOf(to) > start;
}

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

export function dailyReportOf(check: DailyCheck): Omit<DailyReportRecord, "id"> {
  const { projects, window } = check;
  const moved = projects
    .flatMap((project) => project.moved)
    .filter(({ fromState, toState }) => isForward(fromState, toState));
  const questions = projects.flatMap((project) => project.questions);
  const scans = projects
    .map(({ scan }) => scan)
    .filter(({ lastScanAt }) => lastScanAt !== null && lastScanAt >= window.from);
  return {
    madeAt: check.generatedAt,
    movedForward: new Set(moved.map(({ nodeId }) => nodeId)).size,
    waitingForDidi: questions.length,
    blockingForDidi: questions.filter(({ blocking }) => blocking).length,
    longestWaitMinutes: Math.max(
      0,
      ...questions.map(({ waitingForMinutes }) => Math.floor(waitingForMinutes)),
    ),
    spentUsd: sum(projects.map(({ spend }) => spend.costUsd)),
    scans: scans.length,
    scansFailed: scans.filter(({ outcome }) => outcome === "failed").length,
    scanFindings: sum(scans.map(({ findings }) => findings)),
    scanNewIdeas: sum(scans.map(({ newIdeas }) => newIdeas.length)),
  };
}

/**
 * Saves the check's numbers. Returns why they could not be saved, or null: the check is Didi's
 * page first, so a failed save must not cost Didi the page.
 */
export async function saveDailyReport(
  { store, ids }: { store: Pick<StoreOps, "insertDailyReport">; ids: IdSource },
  check: DailyCheck,
): Promise<string | null> {
  try {
    await store.insertDailyReport({ id: ids.next(), ...dailyReportOf(check) });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

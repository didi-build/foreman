// The weekly model test's summary for the daily check (ADR 0117, D-428, D-430, O-156): per model,
// how many cases it got right and what it cost in the latest week with results; which cases
// changed outcome since the week before; and which cases every tested model has got right in each
// of the last 8 weeks with results, as candidates to replace with harder ones (D-428). Plain logic
// over the stored Jobs and results: no clock, no store, no text a model wrote.
//
// A week's results are those of its finished Jobs, one per pass (D-553). Every started run counts:
// a model's line is its correct runs of all its runs that week, and a case with both correct and
// other outcomes on one model that week is named as unsteady. Weeks are compared by each case's
// majority on a model: right when more than half its started runs were correct. A skipped run
// counts only for the week's skipped totals: at the cap, or out of the Job's time (D-558). Outcomes are compared only at the same case version
// (ADR 0117: editing a case raises its version).
//
// The holdout (D-554) is never named by case: its runs count only as totals per model and role,
// in the week's `holdout` lines. The model lines, the unsteady cases, the changes and the 8-week
// flag read the open set only, so the line read every day gives nothing to tune against. The cost
// of a model counts every run it made.
import type { JobFailure } from "./model-eval.ts";
import type { ModelEvalJob, ModelEvalResult } from "./store.ts";

/** How many weeks in a row a case must pass on every tested model to be flagged (D-428). */
export const REPLACE_AFTER_WEEKS = 8;

export interface ModelEvalModelLine {
  model: string;
  provider: string;
  baseline: boolean;
  /** Its correct runs, of `total`, every open-set run it started in the week's passes (D-553). */
  correct: number;
  total: number;
  costUsd: number;
}

export interface ModelEvalWeek {
  /** The Sunday (UTC) the week starts on. */
  weekStart: string;
  baseline: boolean;
  capUsd: number;
  /** What the week's finished Jobs spent. */
  costUsd: number;
  /** The week's finished Jobs, one per pass (D-553). */
  passes: number;
  /** Runs that started, and runs skipped, across the week's finished Jobs. */
  runs: number;
  /** Runs skipped at the cap (`cap_reached`). */
  skipped: number;
  /** Runs skipped because their minute limit no longer fit in the Job's time (D-558). */
  skippedForTime: number;
  models: ModelEvalModelLine[];
  /** The holdout's totals per model and role (D-554), never a case id. */
  holdout: ModelEvalHoldoutLine[];
}

/** One model's holdout runs of one role in the week (D-554). */
export interface ModelEvalHoldoutLine {
  model: string;
  provider: string;
  baseline: boolean;
  role: ModelEvalResult["role"];
  correct: number;
  total: number;
}

export interface ModelEvalChange {
  caseId: string;
  model: string;
  provider: string;
}

/** A case whose runs on one model in the latest week did not all have the same outcome (D-553). */
export interface ModelEvalUnsteady extends ModelEvalChange {
  correct: number;
  total: number;
}

export interface ModelEvalSummary {
  /** The latest week with a finished Job, or null when none has finished. */
  latest: ModelEvalWeek | null;
  /** The week before it with a finished Job, which the changes compare with. */
  previousWeekStart: string | null;
  newlyWrong: ModelEvalChange[];
  newlyRight: ModelEvalChange[];
  /** Cases with mixed outcomes on a model in the latest week, in the order they first ran. */
  unsteady: ModelEvalUnsteady[];
  /** Case ids every tested model got right in each of the last 8 weeks with results (D-428). */
  replaceCandidates: string[];
  /** The Job still running, if one is. */
  running: { weekStart: string; startedAt: Date } | null;
  /** The newest Job, when it failed after the latest finished one. */
  failed: {
    weekStart: string;
    startedAt: Date;
    reason: JobFailure;
    detail: string | null;
  } | null;
}

interface WeekRows {
  weekStart: string;
  jobs: ModelEvalJob[];
  rows: ModelEvalResult[];
  /** Every started open-set run of each case on each model, in the order they ran. */
  started: Map<string, ModelEvalResult[]>;
  /** Every started holdout run, in the order they ran (D-554). */
  holdout: ModelEvalResult[];
}

const keyOf = (r: Pick<ModelEvalResult, "caseId" | "provider" | "model">): string =>
  `${r.caseId}\u0000${r.provider}\u0000${r.model}`;

const roundUsd = (usd: number): number => Math.round(usd * 1_000_000) / 1_000_000;

/** The finished weeks, newest first, each with its rows in the order they ran. */
function finishedWeeks(
  jobs: readonly ModelEvalJob[],
  results: readonly ModelEvalResult[],
): WeekRows[] {
  const finished = jobs
    .filter((j) => j.end?.outcome === "finished")
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  const order = new Map(finished.map((j, i) => [j.id, i]));
  const weeks = new Map<string, WeekRows>();
  for (const job of finished) {
    const week: WeekRows = weeks.get(job.weekStart) ?? {
      weekStart: job.weekStart,
      jobs: [],
      rows: [],
      started: new Map(),
      holdout: [],
    };
    week.jobs.push(job);
    weeks.set(job.weekStart, week);
  }
  const rows = results
    .filter((r) => order.has(r.jobId))
    .sort(
      (a, b) => (order.get(a.jobId) ?? 0) - (order.get(b.jobId) ?? 0) || a.seq - b.seq,
    );
  const weekOfJob = new Map(finished.map((j) => [j.id, j.weekStart]));
  for (const row of rows) {
    const week = weeks.get(weekOfJob.get(row.jobId) as string) as WeekRows;
    week.rows.push(row);
    if (row.outcome === "skipped") continue;
    if (row.caseSet === "holdout") {
      week.holdout.push(row);
    } else {
      const key = keyOf(row);
      week.started.set(key, [...(week.started.get(key) ?? []), row]);
    }
  }
  return [...weeks.values()].sort((a, b) => b.weekStart.localeCompare(a.weekStart));
}

function weekOf(week: WeekRows): ModelEvalWeek {
  const models: ModelEvalModelLine[] = [];
  const lineOf = (r: ModelEvalResult): ModelEvalModelLine => {
    let line = models.find((m) => m.model === r.model && m.provider === r.provider);
    if (!line) {
      line = {
        model: r.model,
        provider: r.provider,
        baseline: r.baseline,
        correct: 0,
        total: 0,
        costUsd: 0,
      };
      models.push(line);
    }
    return line;
  };
  for (const row of week.rows) {
    const line = lineOf(row);
    line.costUsd = roundUsd(line.costUsd + row.costUsd);
  }
  for (const runs of week.started.values()) {
    for (const row of runs) {
      const line = lineOf(row);
      line.total += 1;
      if (row.outcome === "correct") line.correct += 1;
    }
  }
  const holdout: ModelEvalHoldoutLine[] = [];
  for (const row of week.holdout) {
    let line = holdout.find(
      (h) =>
        h.model === row.model && h.provider === row.provider && h.role === row.role,
    );
    if (!line) {
      line = {
        model: row.model,
        provider: row.provider,
        baseline: row.baseline,
        role: row.role,
        correct: 0,
        total: 0,
      };
      holdout.push(line);
    }
    line.total += 1;
    if (row.outcome === "correct") line.correct += 1;
  }
  const latestJob = week.jobs.at(-1) as ModelEvalJob;
  const skippedRows = week.rows.filter((r) => r.outcome === "skipped");
  const skippedForTime = skippedRows.filter((r) => r.reason === "time_reached").length;
  return {
    weekStart: week.weekStart,
    baseline: week.jobs.some((j) => j.baseline),
    passes: week.jobs.length,
    capUsd: latestJob.capUsd,
    costUsd: roundUsd(week.jobs.reduce((sum, j) => sum + (j.end?.spentUsd ?? 0), 0)),
    runs: week.rows.length - skippedRows.length,
    skipped: skippedRows.length - skippedForTime,
    skippedForTime,
    models,
    holdout,
  };
}

const correctRuns = (runs: readonly ModelEvalResult[]): number =>
  runs.filter((r) => r.outcome === "correct").length;

/** A case's majority on a model in a week: right when more than half its runs were correct. */
const mostlyRight = (runs: readonly ModelEvalResult[]): boolean =>
  correctRuns(runs) * 2 > runs.length;

/** The case version a week's runs of a case on a model share, or null when they differ. */
function versionOf(runs: readonly ModelEvalResult[]): number | null {
  const [first] = runs;
  return first && runs.every((r) => r.caseVersion === first.caseVersion)
    ? first.caseVersion
    : null;
}

/**
 * Cases whose majority on a model changed between the two weeks, with every run of both weeks at
 * the same case version.
 */
function changes(
  latest: WeekRows,
  previous: WeekRows,
): { newlyWrong: ModelEvalChange[]; newlyRight: ModelEvalChange[] } {
  const newlyWrong: ModelEvalChange[] = [];
  const newlyRight: ModelEvalChange[] = [];
  for (const [key, now] of latest.started) {
    const before = previous.started.get(key);
    const version = versionOf(now);
    if (!before || version === null || versionOf(before) !== version) continue;
    const [first] = now as [ModelEvalResult];
    const change = {
      caseId: first.caseId,
      model: first.model,
      provider: first.provider,
    };
    const wasRight = mostlyRight(before);
    const isRight = mostlyRight(now);
    if (wasRight && !isRight) newlyWrong.push(change);
    if (!wasRight && isRight) newlyRight.push(change);
  }
  return { newlyWrong, newlyRight };
}

/** D-553: each case with both correct and other runs on one model in the week. */
function unsteady(week: WeekRows): ModelEvalUnsteady[] {
  return [...week.started.values()].flatMap((runs) => {
    const correct = correctRuns(runs);
    if (correct === 0 || correct === runs.length) return [];
    const [first] = runs as [ModelEvalResult];
    return [
      {
        caseId: first.caseId,
        model: first.model,
        provider: first.provider,
        correct,
        total: runs.length,
      },
    ];
  });
}

/**
 * D-428: each case that, in each of the last 8 weeks with results, ran on at least one model, at
 * the same version, and every run of it on every model was right (D-553).
 */
function replaceCandidates(weeks: readonly WeekRows[]): string[] {
  const last = weeks.slice(0, REPLACE_AFTER_WEEKS);
  if (last.length < REPLACE_AFTER_WEEKS) return [];
  const [newest] = last;
  const cases = new Map<string, number>();
  for (const runs of (newest as WeekRows).started.values()) {
    for (const row of runs) cases.set(row.caseId, row.caseVersion);
  }
  return [...cases.entries()]
    .filter(([caseId, version]) =>
      last.every((week) => {
        const own = [...week.started.values()]
          .flat()
          .filter((r) => r.caseId === caseId);
        return (
          own.length > 0 &&
          own.every((r) => r.caseVersion === version && r.outcome === "correct")
        );
      }),
    )
    .map(([caseId]) => caseId)
    .sort();
}

/** The summary of the stored Jobs and their results (see above). */
export function modelEvalSummary(
  jobs: readonly ModelEvalJob[],
  results: readonly ModelEvalResult[],
): ModelEvalSummary {
  const weeks = finishedWeeks(jobs, results);
  const [latest, previous] = weeks;
  const byStart = [...jobs].sort(
    (a, b) => a.startedAt.getTime() - b.startedAt.getTime(),
  );
  const open = byStart.filter((j) => j.end === null).at(-1);
  const newest = byStart.at(-1);
  const latestFinished = byStart.filter((j) => j.end?.outcome === "finished").at(-1);
  const failed =
    newest?.end?.outcome === "failed" &&
    (!latestFinished || newest.startedAt.getTime() > latestFinished.startedAt.getTime())
      ? newest
      : undefined;
  return {
    latest: latest ? weekOf(latest) : null,
    previousWeekStart: previous?.weekStart ?? null,
    ...(latest && previous
      ? changes(latest, previous)
      : { newlyWrong: [], newlyRight: [] }),
    unsteady: latest ? unsteady(latest) : [],
    replaceCandidates: replaceCandidates(weeks),
    running: open ? { weekStart: open.weekStart, startedAt: open.startedAt } : null,
    failed:
      failed && failed.end
        ? {
            weekStart: failed.weekStart,
            startedAt: failed.startedAt,
            reason: failed.end.reason as JobFailure,
            detail: failed.end.detail,
          }
        : null,
  };
}

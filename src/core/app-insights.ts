// What the app's Insights and developer log show, worked out from the stored records (ADR 0126,
// slice 3b). Pure, as ./app-workspace.ts is. The names follow the app's own types.
//
// - Costs: what the runs that ended cost, by Toronto day, project and persona, for the last seven
//   days. A run with no recorded cost adds nothing.
// - Daily reports: the newest saved daily check of each day.
// - The use of the models and the fixed bills: ./app-usage.ts.
// - How well the team works: ./app-team.ts.
// - The log: the latest runs, moves, GitHub deliveries and scans, in one list. It names ids,
//   titles, models, counts and outcomes. It never carries a run's own text, a move's reason or a
//   delivery's content.
import { personaOfBot } from "./app-personas.ts";
import { appTeam, type AppTeam, type AppTeamRecords } from "./app-team.ts";
import { appUsage, type AppUsage, type AppUsageRecords } from "./app-usage.ts";
import type { PersonaId } from "./personas.ts";
import type { DailyReportRecord, Run } from "./store.ts";

/** The days in the app are Didi's days, as in the daily check. */
export const TIME_ZONE = "America/Toronto";

/** The days of costs the app shows, today included. */
export const COST_DAYS = 7;

/** What one role's ended runs cost in one project on one day. */
export interface AppCostRow {
  /** The Toronto day the runs ended, as YYYY-MM-DD. */
  day: string;
  /** Null for the main chat, which belongs to no project. */
  projectId: string | null;
  /** The role of the runs, or the persona of a chat's calls. */
  bot: string;
  usd: number;
}

export type AppReportRow = Omit<DailyReportRecord, "id">;

export type AppRunRow = Pick<
  Run,
  "id" | "bot" | "model" | "startedAt" | "endedAt" | "outcome" | "turns" | "minutes"
> & { costUsd: number | null; title: string | null; project: string };

export interface AppMoveRow {
  id: string;
  title: string;
  project: string;
  fromState: string;
  toState: string;
  mode: "applied" | "dry_run";
  at: Date;
}

export interface AppDeliveryRow {
  id: string;
  eventType: string;
  repository: string | null;
  outcome: "recorded" | "ignored" | "rejected";
  reason: string | null;
  at: Date;
}

export interface AppScanRow {
  id: string;
  project: string;
  outcome: "scanned" | "failed";
  commitSha: string | null;
  at: Date;
}

/** The records behind Insights and the log, as the store returns them. */
export interface AppInsightRecords {
  costs: AppCostRow[];
  reports: AppReportRow[];
  usage: AppUsageRecords;
  team: AppTeamRecords;
  latest: {
    runs: AppRunRow[];
    moves: AppMoveRow[];
    deliveries: AppDeliveryRow[];
    scans: AppScanRow[];
  };
}

export interface AppCost {
  day: string;
  /** Null for the main chat. */
  projectId: string | null;
  persona: PersonaId;
  usd: number;
}

export interface AppDailyReport {
  day: string;
  movedForward: number;
  waitingForDidi: number;
  /** Null in the reports from before these were counted (D-618). */
  blockingForDidi: number | null;
  longestWaitMinutes: number | null;
  spentUsd: number;
  scan: string;
}

export interface AppLogEvent {
  id: string;
  at: string;
  area: "run" | "github" | "system";
  level: "ok" | "warning" | "error";
  text: string;
  details: Record<string, string>;
}

export interface AppInsights {
  /** Oldest day first. */
  costs: AppCost[];
  /** Newest first. */
  reports: AppDailyReport[];
  usage: AppUsage;
  team: AppTeam;
  /** Newest first. */
  log: AppLogEvent[];
}

/** The Toronto day of a moment, as YYYY-MM-DD, which is how Canadian English writes a date. */
export function torontoDay(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

/** The first of the days of costs that end on `today`. */
export function firstCostDay(today: string): string {
  const first = new Date(`${today}T00:00:00Z`);
  first.setUTCDate(first.getUTCDate() - (COST_DAYS - 1));
  return first.toISOString().slice(0, 10);
}

function costsOf(rows: AppCostRow[], today: string): AppCost[] {
  const first = firstCostDay(today);
  const costs = new Map<string, AppCost>();
  for (const { day, projectId, bot, usd } of rows) {
    const persona = personaOfBot(bot);
    if (persona === undefined || day < first || day > today) continue;
    const key = `${day} ${projectId ?? ""} ${persona}`;
    const earlier = costs.get(key)?.usd ?? 0;
    costs.set(key, { day, projectId, persona, usd: earlier + usd });
  }
  return [...costs.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, cost]) => cost);
}

const counted = (count: number, one: string): string =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

function scanText(report: AppReportRow): string {
  const { scans, scansFailed, scanFindings, scanNewIdeas } = report;
  if (scans === 0) return "No scan ran";
  if (scansFailed === scans) return "The scan failed";
  const found =
    scanFindings === 0
      ? "Nothing found"
      : `${counted(scanFindings, "finding")}, ${
          scanNewIdeas === 0
            ? "nothing new"
            : `${counted(scanNewIdeas, "new idea")} filed`
        }`;
  return scansFailed === 0 ? found : `${found}, ${counted(scansFailed, "scan")} failed`;
}

function reportsOf(rows: AppReportRow[]): AppDailyReport[] {
  const newestOfDay = new Map<string, AppReportRow>();
  const newestFirst = [...rows].sort((a, b) => b.madeAt.getTime() - a.madeAt.getTime());
  for (const row of newestFirst) {
    const day = torontoDay(row.madeAt);
    if (!newestOfDay.has(day)) newestOfDay.set(day, row);
  }
  return [...newestOfDay].map(([day, row]) => ({
    day,
    movedForward: row.movedForward,
    waitingForDidi: row.waitingForDidi,
    blockingForDidi: row.blockingForDidi,
    longestWaitMinutes: row.longestWaitMinutes,
    spentUsd: row.spentUsd,
    scan: scanText(row),
  }));
}

const ROLE_NAMES: Readonly<Record<string, string>> = {
  triage: "Triage",
  council: "The team",
  designer: "Designer",
  developer: "Developer",
  qa: "QA",
};

const RUN_ENDS: Readonly<
  Record<NonNullable<Run["outcome"]>, { level: AppLogEvent["level"]; text: string }>
> = {
  success: { level: "ok", text: "finished" },
  cancelled: { level: "warning", text: "was cancelled" },
  usage_exhausted: {
    level: "warning",
    text: "stopped: the model's usage limit was reached",
  },
  fail: { level: "error", text: "failed" },
  timeout: { level: "error", text: "stopped: out of time" },
  budget_exceeded: { level: "error", text: "stopped: over its budget" },
};

/** The details that have a value, in their order. */
function detailsOf(entries: Record<string, string | null>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(entries).filter(
      (entry): entry is [string, string] => entry[1] !== null,
    ),
  );
}

const numeral = (value: number | null, digits = 0): string | null =>
  value === null ? null : value.toFixed(digits);

function runEvent(run: AppRunRow): AppLogEvent {
  const end = run.outcome === null ? null : RUN_ENDS[run.outcome];
  return {
    id: `run-${run.id}`,
    at: (run.endedAt ?? run.startedAt).toISOString(),
    area: "run",
    level: end?.level ?? "ok",
    text: `${ROLE_NAMES[run.bot] ?? run.bot} run ${end?.text ?? "started"}`,
    details: detailsOf({
      project: run.project,
      item: run.title,
      run: run.id,
      model: run.model,
      outcome: run.outcome,
      turns: numeral(run.turns),
      minutes: numeral(run.minutes, 1),
      cost: run.costUsd === null ? null : `$${run.costUsd.toFixed(4)}`,
    }),
  };
}

/** A state's id in words, such as "in QA review". */
const stateWords = (state: string): string =>
  state
    .replaceAll("_", " ")
    .replace(/\bqa\b/, "QA")
    .replace(/\bdidi\b/, "Didi");

function moveEvent(move: AppMoveRow): AppLogEvent {
  const planned = move.mode === "dry_run";
  return {
    id: `move-${move.id}`,
    at: move.at.toISOString(),
    area: "system",
    level: move.toState.startsWith("escalated_") ? "warning" : "ok",
    text: `"${move.title}" ${planned ? "would now be" : "is now"} ${stateWords(move.toState)}`,
    details: detailsOf({
      project: move.project,
      from: move.fromState,
      to: move.toState,
      "dry run": planned ? "yes" : null,
    }),
  };
}

const DELIVERY_WORDS: Readonly<Record<AppDeliveryRow["outcome"], string>> = {
  recorded: "used",
  ignored: "not needed",
  rejected: "refused",
};

function deliveryEvent(delivery: AppDeliveryRow): AppLogEvent {
  return {
    id: `github-${delivery.id}`,
    at: delivery.at.toISOString(),
    area: "github",
    level: delivery.outcome === "rejected" ? "warning" : "ok",
    text: `GitHub sent ${delivery.eventType.replaceAll("_", " ")}: ${DELIVERY_WORDS[delivery.outcome]}`,
    details: detailsOf({
      repository: delivery.repository,
      delivery: delivery.id,
      reason: delivery.reason,
    }),
  };
}

function scanEvent(scan: AppScanRow): AppLogEvent {
  const failed = scan.outcome === "failed";
  return {
    id: `scan-${scan.id}`,
    at: scan.at.toISOString(),
    area: "system",
    level: failed ? "error" : "ok",
    text: `Scan of ${scan.project} ${failed ? "failed" : "finished"}`,
    details: detailsOf({ project: scan.project, commit: scan.commitSha }),
  };
}

export function appInsights(records: AppInsightRecords, now: Date): AppInsights {
  const { runs, moves, deliveries, scans } = records.latest;
  return {
    costs: costsOf(records.costs, torontoDay(now)),
    reports: reportsOf(records.reports),
    usage: appUsage(records.usage, torontoDay(now)),
    team: appTeam(records.team, torontoDay(now)),
    log: [
      ...runs.map(runEvent),
      ...moves.map(moveEvent),
      ...deliveries.map(deliveryEvent),
      ...scans.map(scanEvent),
    ].sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id)),
  };
}

// How well the team works, for the app's Team Insights (ADR 0132, D-618): how often Quality sends
// work back, how many runs of each persona finish on each model and what they cost, and how the
// models did in the weekly test, job by job. From Foreman's own records. Pure.
import { personaOfBot } from "./app-personas.ts";
import type { EvalRole } from "./model-eval.ts";
import type { PersonaId } from "./personas.ts";

/** The weeks shown, this one included. A week starts on Sunday, as the weekly model test's does. */
export const TEAM_WEEKS = 12;

/** The days whose model test results count as the latest. */
export const MODEL_TEST_DAYS = 7;

/** Where QA's fail sends an item. `building_components` is in moves from before ADR 0120. */
export const SENT_BACK_TO: readonly string[] = [
  "in_development",
  "finishing_design",
  "building_components",
];

/** Where QA's pass sends an item. */
export const PASSED_TO = "verifying_on_staging";

/** The reviews that ended on one Toronto day. */
export interface AppReviewRow {
  day: string;
  passed: number;
  sentBack: number;
}

/** The ended runs of one role on one model. Cancelled runs are left out. */
export interface AppTeamRunRow {
  bot: string;
  model: string;
  finished: number;
  ended: number;
  usd: number;
}

/** One model's open cases in the latest weekly test. The holdout is never sent (D-554). */
export interface AppModelTest {
  model: string;
  correct: number;
  total: number;
  usd: number;
}

/** What the weekly test tests a model on: reviewing, planning and the Council. */
export type AppTestedJob = EvalRole;

/** One model's open cases for one job in one week's test. */
export interface AppModelTestResult extends AppModelTest {
  job: AppTestedJob;
  /** Claude, which is tested once a month to compare with. */
  baseline: boolean;
}

/** A tested job and a model for it. */
export interface AppModelInUse {
  job: AppTestedJob;
  model: string;
}

/** The records behind Team Insights, as the store returns them. */
export interface AppTeamRecords {
  reviews: AppReviewRow[];
  runs: AppTeamRunRow[];
  modelTest: AppModelTest[];
  modelTestWeeks: { week: string; results: AppModelTestResult[] }[];
  modelsInUse: AppModelInUse[];
  /** The models Didi may give each job in the app, the one in use too when it is one (D-667). */
  modelChoices: AppModelInUse[];
}

export interface AppTeam {
  /** Oldest week first, the empty ones too. `week` is its Sunday, as YYYY-MM-DD. */
  reviews: { week: string; passed: number; sentBack: number }[];
  runs: {
    persona: PersonaId;
    model: string;
    finished: number;
    ended: number;
    usd: number;
  }[];
  /** The last 7 days. For app versions from before `modelTestWeeks`. */
  modelTest: AppModelTest[];
  /** Oldest first. A week between two tested ones that has no results is there, empty. */
  modelTestWeeks: { week: string; results: AppModelTestResult[] }[];
  modelsInUse: AppModelInUse[];
  /** The models Didi may give each job in the app, the one in use too when it is one (D-667). */
  modelChoices: AppModelInUse[];
}

function dayAfter(day: string, days: number): string {
  const moved = new Date(`${day}T00:00:00Z`);
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10);
}

/** The Sunday of a day's week. */
const weekOf = (day: string): string =>
  dayAfter(day, -new Date(`${day}T00:00:00Z`).getUTCDay());

/** The first day of the weeks that end with today's. */
export const firstTeamDay = (today: string): string =>
  dayAfter(weekOf(today), -7 * (TEAM_WEEKS - 1));

function runsOf(rows: AppTeamRunRow[]): AppTeam["runs"] {
  const groups = new Map<string, AppTeam["runs"][number]>();
  for (const { bot, model, finished, ended, usd } of rows) {
    const persona = personaOfBot(bot);
    if (persona === undefined) continue;
    const key = `${persona} ${model}`;
    const before = groups.get(key) ?? { finished: 0, ended: 0, usd: 0 };
    groups.set(key, {
      persona,
      model,
      finished: before.finished + finished,
      ended: before.ended + ended,
      usd: before.usd + usd,
    });
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, group]) => group);
}

/** The tested weeks, with the empty ones between them. */
function testWeeksOf(
  tested: AppTeamRecords["modelTestWeeks"],
): AppTeam["modelTestWeeks"] {
  const byWeek = new Map(tested.map(({ week, results }) => [week, results]));
  const weeks = [...byWeek.keys()].sort();
  const last = weeks.at(-1);
  const all: AppTeam["modelTestWeeks"] = [];
  for (let week = weeks[0]; week && last && week <= last; week = dayAfter(week, 7))
    all.push({ week, results: byWeek.get(week) ?? [] });
  return all;
}

export function appTeam(records: AppTeamRecords, today: string): AppTeam {
  const first = firstTeamDay(today);
  const reviews = Array.from({ length: TEAM_WEEKS }, (_, index) => {
    const week = dayAfter(first, 7 * index);
    const own = records.reviews.filter(({ day }) => weekOf(day) === week);
    return {
      week,
      passed: own.reduce((sum, { passed }) => sum + passed, 0),
      sentBack: own.reduce((sum, { sentBack }) => sum + sentBack, 0),
    };
  });
  return {
    reviews,
    runs: runsOf(records.runs),
    modelTest: records.modelTest,
    modelTestWeeks: testWeeksOf(records.modelTestWeeks),
    modelsInUse: records.modelsInUse,
    modelChoices: records.modelChoices,
  };
}

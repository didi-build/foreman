// What the models and Windmill used, for the graphs in the app's Insights (ADR 0132). Pure.
//
// - Models: dollars, requests and tokens by Toronto day and model, from Foreman's own records: the
//   agents' runs, the chat and the weekly model test.
// - Windmill: its own count of the month's executions, which the reconcile pass saves (D-167). A
//   day's use is the difference between two readings, so the first day has none. Windmill counts
//   by UTC month, so its days are UTC days.

/** The days of use the app shows, today included. */
export const USAGE_DAYS = 30;

/** Windmill's Team plan (D-453): each started block of executions in a month costs one seat. */
export const EXECUTIONS_PER_SEAT = 10_000;
export const SEAT_USD = 10;

/** What one model used on one day. */
export interface AppModelUse {
  /** The Toronto day, as YYYY-MM-DD. */
  day: string;
  model: string;
  usd: number;
  requests: number;
  /** Everything read, `cachedTokens` included. */
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
}

export interface WindmillReading {
  readAt: Date;
  monthExecutions: number;
}

export interface AppUsageRecords {
  models: AppModelUse[];
  /** The last reading of each UTC day, oldest first. */
  windmill: WindmillReading[];
}

export interface AppWindmillUse {
  /** The UTC month of the count, as YYYY-MM. */
  month: string;
  executions: number;
  /** What the month costs so far. */
  usd: number;
  /** The month's days that are known, oldest first. */
  days: { day: string; executions: number }[];
}

export interface AppUsage {
  models: AppModelUse[];
  /** Null until the first reading. */
  windmill: AppWindmillUse | null;
}

/** The first of the days of use that end on `today`. */
export function firstUsageDay(today: string): string {
  const first = new Date(`${today}T00:00:00Z`);
  first.setUTCDate(first.getUTCDate() - (USAGE_DAYS - 1));
  return first.toISOString().slice(0, 10);
}

const utcDay = (at: Date): string => at.toISOString().slice(0, 10);
const utcMonth = (at: Date): string => at.toISOString().slice(0, 7);

export const windmillCostUsd = (executions: number): number =>
  Math.max(1, Math.ceil(executions / EXECUTIONS_PER_SEAT)) * SEAT_USD;

function windmillUse(readings: WindmillReading[]): AppWindmillUse | null {
  const latest = readings.at(-1);
  if (latest === undefined) return null;
  const month = utcMonth(latest.readAt);
  const days = readings.flatMap((reading, index) => {
    const before = readings[index - 1];
    if (before === undefined || utcMonth(reading.readAt) !== month) return [];
    // The count starts again at 0 with each month.
    const from = utcMonth(before.readAt) === month ? before.monthExecutions : 0;
    return [
      {
        day: utcDay(reading.readAt),
        executions: Math.max(0, reading.monthExecutions - from),
      },
    ];
  });
  return {
    month,
    executions: latest.monthExecutions,
    usd: windmillCostUsd(latest.monthExecutions),
    days,
  };
}

export function appUsage(records: AppUsageRecords, today: string): AppUsage {
  const first = firstUsageDay(today);
  return {
    models: records.models.filter(({ day }) => day >= first && day <= today),
    windmill: windmillUse(records.windmill),
  };
}

// What the models used, for the graphs in the app's Insights (ADR 0132): dollars, requests and
// tokens by Toronto day and model, from Foreman's own records. Those are the agents' runs, the chat
// and the weekly model test. Pure.

/** The days of use the app shows, today included. */
export const USAGE_DAYS = 30;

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

export interface AppUsage {
  models: AppModelUse[];
}

/** The first of the days of use that end on `today`. */
export function firstUsageDay(today: string): string {
  const first = new Date(`${today}T00:00:00Z`);
  first.setUTCDate(first.getUTCDate() - (USAGE_DAYS - 1));
  return first.toISOString().slice(0, 10);
}

export function appUsage(records: AppUsage, today: string): AppUsage {
  const first = firstUsageDay(today);
  return {
    models: records.models.filter(({ day }) => day >= first && day <= today),
  };
}

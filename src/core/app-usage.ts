// What the models used, for the graphs in the app's Insights (ADR 0132): dollars, requests and
// tokens by Toronto day and model, from Foreman's own records. Those are the agents' runs, the chat
// and the weekly model test. The fixed bills beside them make up the overview of all costs. Pure.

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

/** A cost that is the same every month, from the provider's list price. */
export interface AppFixedBill {
  id: string;
  name: string;
  /** What it pays for, in a few words. */
  detail: string;
  usdPerMonth: number;
}

/** The records of use, as the store returns them. */
export interface AppUsageRecords {
  models: AppModelUse[];
}

export interface AppUsage extends AppUsageRecords {
  bills: AppFixedBill[];
}

/**
 * What hosting Foreman costs, from docs/costs.md, section 1 (D-616). Change both together. Windmill
 * is left out: Foreman will soon host it itself (D-614).
 */
const FIXED_BILLS: readonly AppFixedBill[] = [
  {
    id: "digitalocean",
    name: "DigitalOcean",
    detail: "three servers, a disk and backup storage",
    usdPerMonth: 78,
  },
  { id: "supabase", name: "Supabase", detail: "the database", usdPerMonth: 25 },
];

/** The first of the days of use that end on `today`. */
export function firstUsageDay(today: string): string {
  const first = new Date(`${today}T00:00:00Z`);
  first.setUTCDate(first.getUTCDate() - (USAGE_DAYS - 1));
  return first.toISOString().slice(0, 10);
}

export function appUsage(records: AppUsageRecords, today: string): AppUsage {
  const first = firstUsageDay(today);
  return {
    models: records.models.filter(({ day }) => day >= first && day <= today),
    bills: [...FIXED_BILLS],
  };
}

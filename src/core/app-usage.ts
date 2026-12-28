// What the models used, for the graphs in the app's Insights (ADR 0132): dollars, requests and
// tokens by Toronto day and model, from DeepInfra's bill (./model-bills.ts) and Foreman's own
// records. Those are the agents' runs, the chat and the weekly model test. The fixed bills beside
// them make up the overview of all costs, and the servers (./app-servers.ts) are what the largest
// of those pays for. Pure.

import { APP_SERVERS, WINDMILL_DISK_USD, type AppServer } from "./app-servers.ts";
import type { BilledModel } from "./store.ts";
import { addDays } from "./toronto-day.ts";

/** The days of use the app shows, today included. */
export const USAGE_DAYS = 30;

/** What one model used on one day. */
export interface AppModelUse extends BilledModel {
  /** The Toronto day, as YYYY-MM-DD. */
  day: string;
}

/** What one project used of one model on one day. */
export interface AppProjectUse extends AppModelUse {
  /** Null for the main chat, which belongs to no project. */
  projectId: string | null;
}

/** Foreman's own count of one model on one day, for one project or for the weekly model test. */
export interface AppCountedUse extends AppProjectUse {
  isModelTest: boolean;
}

/** What DeepInfra billed on one day; no models when nothing was used. */
export interface AppBillDay {
  day: string;
  models: BilledModel[];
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
  /** Foreman's own count: the agents' runs, the chat and the weekly model test. */
  counted: AppCountedUse[];
  deepInfraDays: AppBillDay[];
}

export interface AppUsage {
  models: AppModelUse[];
  /** The last day whose DeepInfra numbers are its bill's, or null while none is. */
  billedThrough: string | null;
  bills: AppFixedBill[];
  /** What the DigitalOcean bill pays for. */
  servers: AppServer[];
  /**
   * The agents' and the chat's use by project (D-640). Always Foreman's own count, because the bill
   * names no project.
   */
  byProject: AppProjectUse[];
}

/**
 * What hosting Foreman costs, from docs/costs.md, section 1 (D-616). Change both together. Windmill
 * is left out: Foreman will soon host it itself (D-614). So is Supabase, whose free plan is in use.
 */
const FIXED_BILLS: readonly AppFixedBill[] = [
  {
    id: "digitalocean",
    name: "DigitalOcean",
    detail: "three servers and a disk",
    usdPerMonth: APP_SERVERS.reduce(
      (sum, { usdPerMonth }) => sum + usdPerMonth,
      WINDMILL_DISK_USD,
    ),
  },
  { id: "cloudflare", name: "Cloudflare", detail: "the Workers plan", usdPerMonth: 5 },
];

/** The first of the days of use that end on `today`. */
export const firstUsageDay = (today: string): string => addDays(today, 1 - USAGE_DAYS);

/** DeepInfra names every model with its maker, as `maker/model`; Anthropic's have no maker. */
const onDeepInfra = (model: string): boolean => model.includes("/");

function withoutTestMark(use: AppCountedUse): AppProjectUse {
  const {
    day,
    model,
    projectId,
    usd,
    requests,
    inputTokens,
    cachedTokens,
    outputTokens,
  } = use;
  return {
    day,
    model,
    projectId,
    usd,
    requests,
    inputTokens,
    cachedTokens,
    outputTokens,
  };
}

/** The use of each model on each day, whoever used it. */
function byDayAndModel(uses: AppCountedUse[]): AppModelUse[] {
  const totals = new Map<string, AppModelUse>();
  for (const { day, model, ...use } of uses) {
    const key = `${day} ${model}`;
    const total = totals.get(key);
    totals.set(key, {
      day,
      model,
      usd: (total?.usd ?? 0) + use.usd,
      requests: (total?.requests ?? 0) + use.requests,
      inputTokens: (total?.inputTokens ?? 0) + use.inputTokens,
      cachedTokens: (total?.cachedTokens ?? 0) + use.cachedTokens,
      outputTokens: (total?.outputTokens ?? 0) + use.outputTokens,
    });
  }
  return [...totals.values()];
}

/**
 * The models' use, a day at a time: DeepInfra's bill where that day was read, Foreman's own count
 * otherwise. The bill also holds the calls Foreman never sees and the runs that were cut off, so
 * for its models it replaces the count and is never added to it (D-623).
 */
export function appUsage(records: AppUsageRecords, today: string): AppUsage {
  const first = firstUsageDay(today);
  const shown = ({ day }: { day: string }) => day >= first && day <= today;
  const billed = records.deepInfraDays.filter(shown);
  const billedDays = new Set(billed.map(({ day }) => day));
  const own = records.counted.filter(shown);
  const counted = byDayAndModel(own).filter(
    ({ day, model }) => !(billedDays.has(day) && onDeepInfra(model)),
  );
  const fromBill = billed.flatMap(({ day, models }) =>
    models.map((use) => ({ day, ...use })),
  );
  return {
    models: [...counted, ...fromBill].sort(
      (a, b) => a.day.localeCompare(b.day) || a.model.localeCompare(b.model),
    ),
    billedThrough: [...billedDays].sort().at(-1) ?? null,
    bills: [...FIXED_BILLS],
    servers: [...APP_SERVERS],
    byProject: own.filter(({ isModelTest }) => !isModelTest).map(withoutTestMark),
  };
}

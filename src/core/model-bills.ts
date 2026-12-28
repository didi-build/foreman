// What a model provider billed, day by day (ADR 0132, D-623). Foreman's own records miss calls made
// outside it and runs that were cut off, so the app's Insights shows the provider's numbers where
// it has them. The daily check calls `saveModelBills`, which reads each finished Toronto day of the
// last month that is not stored yet, and the latest ones again. The provider is behind a port
// (src/adapters/model-bill/deepinfra.ts).
import { firstUsageDay } from "./app-usage.ts";
import type { Clock } from "./library.ts";
import { nextDay, startOfTorontoDay, torontoDay } from "./toronto-day.ts";
import type { BilledModel, StoreOps } from "./store.ts";

/** The one provider that is read. Anthropic's few runs keep Foreman's own count. */
export const BILLED_PROVIDER = "deepinfra";

/** A stored day read less than this long after it ended is read again: its bill may have grown. */
const SETTLES_AFTER_MS = 48 * 60 * 60_000;

export interface ModelBill {
  /** What each model used from `from` up to, but not at, `to`. */
  read(from: Date, to: Date): Promise<BilledModel[]>;
}

export interface ModelBillDeps {
  store: Pick<StoreOps, "listModelBillDays" | "saveModelBillDay">;
  clock: Clock;
  modelBill: ModelBill;
}

/**
 * Stores the days that are due, oldest first. Returns why it stopped, or null: the daily check is
 * Didi's page first, so a bill that cannot be read must not cost Didi the page. The days it did
 * not reach are due again the next time.
 */
export async function saveModelBills({
  store,
  clock,
  modelBill,
}: ModelBillDeps): Promise<string | null> {
  try {
    const now = clock.now();
    const today = torontoDay(now);
    const first = firstUsageDay(today);
    const stored = new Map(
      (await store.listModelBillDays(BILLED_PROVIDER, first)).map((bill) => [
        bill.day,
        bill.readAt.getTime(),
      ]),
    );
    for (let day = first; day < today; day = nextDay(day)) {
      const end = startOfTorontoDay(nextDay(day));
      const readAt = stored.get(day);
      if (readAt !== undefined && readAt >= end.getTime() + SETTLES_AFTER_MS) continue;
      await store.saveModelBillDay({
        provider: BILLED_PROVIDER,
        day,
        models: await modelBill.read(startOfTorontoDay(day), end),
        readAt: now,
      });
    }
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

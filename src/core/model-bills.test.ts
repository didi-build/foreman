// Seam: which days of the provider's bill are read and stored (ADR 0132, D-623), with the memory
// store and a fake bill. Made-up data only.
import { describe, expect, it } from "vitest";

import { createMemoryStore } from "./memory-store.ts";
import { saveModelBills, type ModelBill } from "./model-bills.ts";

const USE = {
  model: "maker/one",
  usd: 1,
  requests: 2,
  inputTokens: 30,
  cachedTokens: 20,
  outputTokens: 4,
};

function setup(at: string) {
  const store = createMemoryStore();
  let now = new Date(at);
  const asked: string[] = [];
  let failsAt: string | null = null;
  const modelBill: ModelBill = {
    async read(from, to) {
      if (from.toISOString() === failsAt) throw new Error("DeepInfra answered 503");
      asked.push(`${from.toISOString()} ${to.toISOString()}`);
      return [USE];
    },
  };
  return {
    asked,
    save: () => saveModelBills({ store, clock: { now: () => now }, modelBill }),
    days: async () =>
      (await store.listModelBillDays("deepinfra", "2026-01-01")).map(({ day }) => day),
    setNow: (next: string) => (now = new Date(next)),
    failAt: (from: string | null) => (failsAt = from),
  };
}

describe("reading the bill (unit)", () => {
  it("first reads every finished day the app shows, and never today", async () => {
    const f = setup("2026-12-28T11:00:00Z");
    expect(await f.save()).toBeNull();
    const days = await f.days();
    expect(days).toHaveLength(29);
    expect([days[0], days.at(-1)]).toEqual(["2026-11-29", "2026-12-27"]);
    expect(f.asked.at(-1)).toBe("2026-12-27T05:00:00.000Z 2026-12-28T05:00:00.000Z");
  });

  it("then reads the new day, and again those whose bill could still have grown", async () => {
    const f = setup("2026-12-28T11:00:00Z");
    await f.save();
    f.asked.length = 0;
    f.setNow("2026-12-29T11:00:00Z");
    expect(await f.save()).toBeNull();
    expect(f.asked.map((window) => window.slice(0, 10))).toEqual([
      "2026-12-26",
      "2026-12-27",
      "2026-12-28",
    ]);
  });

  it("says why it stopped, keeps the days it had, and goes on from there", async () => {
    const f = setup("2026-12-28T11:00:00Z");
    f.failAt("2026-12-01T05:00:00.000Z");
    expect(await f.save()).toBe("DeepInfra answered 503");
    expect(await f.days()).toEqual(["2026-11-29", "2026-11-30"]);
    f.failAt(null);
    expect(await f.save()).toBeNull();
    expect(await f.days()).toHaveLength(29);
  });
});

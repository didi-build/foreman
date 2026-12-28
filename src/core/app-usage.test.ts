// Seam: what the graphs in Insights show (ADR 0132), unit on plain records. The reads are tested in
// test/db/app-store.test.ts. Made-up data only.
import { describe, expect, it } from "vitest";

import { appUsage, type AppModelUse } from "./app-usage.ts";

const use = (day: string): AppModelUse => ({
  day,
  model: "maker/model-1",
  usd: 1,
  requests: 2,
  inputTokens: 30,
  cachedTokens: 20,
  outputTokens: 4,
});

describe("the models' use", () => {
  it("keeps the last thirty days, today included", () => {
    const days = ["2026-11-28", "2026-11-29", "2026-12-28", "2026-12-29"];
    const { models } = appUsage({ models: days.map(use) }, "2026-12-28");
    expect(models.map(({ day }) => day)).toEqual(["2026-11-29", "2026-12-28"]);
  });
});

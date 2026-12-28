// Seam: what the graphs in Insights show (ADR 0132), unit on plain records. The reads are tested in
// test/db/app-store.test.ts. Made-up data only.
import { describe, expect, it } from "vitest";

import { appUsage, type AppModelUse } from "./app-usage.ts";

const use = (day: string, model = "maker/model-1"): AppModelUse => ({
  day,
  model,
  usd: 1,
  requests: 2,
  inputTokens: 30,
  cachedTokens: 20,
  outputTokens: 4,
});

describe("the models' use", () => {
  it("keeps the last thirty days, today included", () => {
    const days = ["2026-11-28", "2026-11-29", "2026-12-28", "2026-12-29"];
    const { models, billedThrough } = appUsage(
      { models: days.map((day) => use(day)), deepInfraDays: [] },
      "2026-12-28",
    );
    expect(models.map(({ day }) => day)).toEqual(["2026-11-29", "2026-12-28"]);
    expect(billedThrough).toBeNull();
  });

  it("shows DeepInfra's bill where a day was read, in place of Foreman's count", () => {
    const billed = {
      model: "maker/model-1",
      usd: 5,
      requests: 9,
      inputTokens: 60,
      cachedTokens: 40,
      outputTokens: 8,
    };
    const { models, billedThrough } = appUsage(
      {
        models: [
          use("2026-12-26"),
          use("2026-12-26", "claude-model"),
          use("2026-12-27"),
          use("2026-12-28"),
        ],
        deepInfraDays: [
          { day: "2026-12-26", models: [billed, { ...billed, model: "maker/tried" }] },
          // Read, and nothing was used: Foreman's count belongs to the day before.
          { day: "2026-12-27", models: [] },
        ],
      },
      "2026-12-28",
    );
    expect(models.map(({ day, model, usd }) => [day, model, usd])).toEqual([
      ["2026-12-26", "claude-model", 1],
      ["2026-12-26", "maker/model-1", 5],
      ["2026-12-26", "maker/tried", 5],
      ["2026-12-28", "maker/model-1", 1],
    ]);
    expect(billedThrough).toBe("2026-12-27");
  });
});

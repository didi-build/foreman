// Seam: what the graphs in Insights show (ADR 0132), unit on plain records. The reads are tested in
// test/db/app-store.test.ts. Made-up data only.
import { describe, expect, it } from "vitest";

import { appUsage, type AppCountedUse } from "./app-usage.ts";

const use = (
  day: string,
  model = "maker/model-1",
  over: Partial<AppCountedUse> = {},
): AppCountedUse => ({
  day,
  model,
  projectId: "p1",
  isModelTest: false,
  usd: 1,
  requests: 2,
  inputTokens: 30,
  cachedTokens: 20,
  outputTokens: 4,
  ...over,
});

describe("the models' use", () => {
  it("keeps the last thirty days, today included", () => {
    const days = ["2026-11-28", "2026-11-29", "2026-12-28", "2026-12-29"];
    const { models, billedThrough } = appUsage(
      { counted: days.map((day) => use(day)), deepInfraDays: [] },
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
        counted: [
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

  it("splits Foreman's own count by project, also on a billed day", () => {
    const day = "2026-12-26";
    const { models, byProject } = appUsage(
      {
        counted: [
          use(day),
          use(day, "maker/model-1", { projectId: "p2", usd: 3 }),
          use(day, "maker/model-1", { projectId: null }),
          use(day, "maker/model-1", { projectId: null, isModelTest: true }),
          use("2026-12-27"),
          use("2026-12-27", "maker/model-1", { projectId: "p2", usd: 3 }),
          use("2026-11-01"),
        ],
        deepInfraDays: [{ day, models: [] }],
      },
      "2026-12-28",
    );
    // Null is the main chat. The weekly model test belongs to no project, so it is left out.
    expect(byProject.map((row) => [row.day, row.projectId, row.usd])).toEqual([
      [day, "p1", 1],
      [day, "p2", 3],
      [day, null, 1],
      ["2026-12-27", "p1", 1],
      ["2026-12-27", "p2", 3],
    ]);
    expect(byProject[0]).not.toHaveProperty("isModelTest");
    // The projects' use of one model on one day is one row among the models.
    expect(models).toEqual([
      {
        day: "2026-12-27",
        model: "maker/model-1",
        usd: 4,
        requests: 4,
        inputTokens: 60,
        cachedTokens: 40,
        outputTokens: 8,
      },
    ]);
  });
});

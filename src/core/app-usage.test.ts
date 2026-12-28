// Seam: what the graphs in Insights show (ADR 0132), unit on plain records. The reads are tested in
// test/db/app-store.test.ts. Made-up data only.
import { describe, expect, it } from "vitest";

import { appUsage, type AppCountedUse, type AppUsageRecords } from "./app-usage.ts";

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

const NONE: AppUsageRecords = {
  counted: [],
  deepInfraDays: [],
  hostingBills: [],
  serverUse: [],
};

describe("the models' use", () => {
  it("keeps the last thirty days, today included", () => {
    const days = ["2026-11-28", "2026-11-29", "2026-12-28", "2026-12-29"];
    const { models, billedThrough } = appUsage(
      { ...NONE, counted: days.map((day) => use(day)) },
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
        ...NONE,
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
        ...NONE,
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

describe("what hosting costs", () => {
  const costOn = (today: string, hostingBills: AppUsageRecords["hostingBills"]) =>
    appUsage({ ...NONE, hostingBills }, today).bills.find(
      ({ id }) => id === "digitalocean",
    )?.usdPerMonth;
  const listed = costOn("2026-12-28", []) ?? NaN;
  const november = {
    month: "2026-11",
    usd: 30,
    taxUsd: 3,
    billedThrough: new Date("2026-12-01T00:00:00Z"),
  };
  const december = {
    month: "2026-12",
    usd: 54,
    taxUsd: 6,
    billedThrough: new Date("2026-12-28T00:00:00Z"),
  };

  it("spreads each month's own bill over the days it covers (D-648)", () => {
    // Two days of November at a dollar and 28 of December at two.
    expect(costOn("2026-12-28", [december, november])).toBe(58);
  });

  it("takes the list price for the days no bill covers", () => {
    expect(costOn("2026-12-28", [december])).toBeCloseTo(56 + (2 * listed) / 30, 1);
    // A bill of the month's first hours says little about a day.
    const january = {
      ...december,
      month: "2027-01",
      usd: 0.5,
      billedThrough: new Date("2027-01-01T06:00:00Z"),
    };
    expect(costOn("2027-01-01", [january, december])).toBeCloseTo(58 + listed / 30, 1);
  });

  it("shows the newest bill, and none when none was read", () => {
    const shown = (bills: AppUsageRecords["hostingBills"]) =>
      appUsage({ ...NONE, hostingBills: bills }, "2026-12-28").hostingBill;
    expect(shown([december, november])).toEqual(december);
    expect(shown([])).toBeNull();
  });
});

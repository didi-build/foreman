// Seam: what the graphs in Insights show (ADR 0132), unit on plain records. The reads are tested in
// test/db/app-store.test.ts. Made-up data only.
import { describe, expect, it } from "vitest";

import {
  appUsage,
  windmillCostUsd,
  type AppModelUse,
  type WindmillReading,
} from "./app-usage.ts";

const TODAY = "2026-12-28";
const use = (day: string): AppModelUse => ({
  day,
  model: "maker/model-1",
  usd: 1,
  requests: 2,
  inputTokens: 30,
  cachedTokens: 20,
  outputTokens: 4,
});
const reading = (readAt: string, monthExecutions: number): WindmillReading => ({
  readAt: new Date(readAt),
  monthExecutions,
});
const windmill = (...readings: WindmillReading[]) =>
  appUsage({ models: [], windmill: readings }, TODAY).windmill;

describe("the models' use", () => {
  it("keeps the last thirty days, today included", () => {
    const days = ["2026-11-28", "2026-11-29", "2026-12-28", "2026-12-29"];
    const { models } = appUsage({ models: days.map(use), windmill: [] }, TODAY);
    expect(models.map(({ day }) => day)).toEqual(["2026-11-29", "2026-12-28"]);
  });
});

describe("Windmill's use", () => {
  it("is not known before the first reading", () => {
    expect(windmill()).toBeNull();
  });

  it("has a total but no day after one reading", () => {
    expect(windmill(reading("2026-12-27T22:00:00Z", 27_900))).toEqual({
      month: "2026-12",
      executions: 27_900,
      usd: 30,
      days: [],
    });
  });

  it("counts a day as the difference from the day before", () => {
    expect(
      windmill(
        reading("2026-12-26T22:00:00Z", 27_000),
        reading("2026-12-27T22:00:00Z", 27_600),
        reading("2026-12-28T18:00:00Z", 28_000),
      )?.days,
    ).toEqual([
      { day: "2026-12-27", executions: 600 },
      { day: "2026-12-28", executions: 400 },
    ]);
  });

  it("starts again with a new month", () => {
    expect(
      windmill(
        reading("2026-12-30T22:00:00Z", 29_000),
        reading("2026-12-31T22:00:00Z", 29_700),
        reading("2027-01-01T22:00:00Z", 500),
      ),
    ).toEqual({
      month: "2027-01",
      executions: 500,
      usd: 10,
      days: [{ day: "2027-01-01", executions: 500 }],
    });
  });

  it.each([
    [0, 10],
    [10_000, 10],
    [10_001, 20],
    [30_000, 30],
    [30_001, 40],
  ])("costs a seat for each started 10,000: %i", (executions, usd) => {
    expect(windmillCostUsd(executions)).toBe(usd);
  });
});

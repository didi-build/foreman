import { describe, expect, it } from "vitest";

import { nextDay, startOfTorontoDay, torontoDay } from "./toronto-day.ts";

describe("Toronto days (unit)", () => {
  it.each([
    ["2026-12-28", "2026-12-28T05:00:00.000Z"],
    ["2026-07-01", "2026-07-01T04:00:00.000Z"],
    // The clocks change at 2 am on these two days, after they have started.
    ["2027-03-14", "2027-03-14T05:00:00.000Z"],
    ["2026-11-01", "2026-11-01T04:00:00.000Z"],
  ])("%s starts at %s", (day, start) => {
    const at = startOfTorontoDay(day);
    expect(at.toISOString()).toBe(start);
    expect(torontoDay(at)).toBe(day);
    expect(torontoDay(new Date(at.getTime() - 1))).not.toBe(day);
  });

  it("goes on past the end of a year", () => {
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
  });
});

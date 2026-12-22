// Seam: what the app may ask to change (unit, D-601). The database's own check of the same bounds is in
// test/db/app-store.test.ts.
import { describe, expect, it } from "vitest";

import { settingChange } from "./app-settings.ts";

describe("a change of a setting from the app", () => {
  it.each([
    [
      { name: "paused", value: true },
      { key: "kill_switch", value: true },
    ],
    [
      { name: "paused", value: false, projectId: "p1" },
      { key: "paused_projects", value: { projectId: "p1", paused: false } },
    ],
    [
      { name: "stuckAfterMinutes", value: 5 },
      { key: "stall_phone_alert_after_minutes", value: 5 },
    ],
    [
      { name: "failedTries", value: 10 },
      { key: "failure_threshold", value: 10 },
    ],
    [
      { name: "dailySpendUsd", value: 12.5 },
      { key: "daily_spend_call_usd", value: 12.5 },
    ],
  ])("reads %j", (fields, change) => {
    expect(settingChange(fields)).toEqual(change);
  });

  it.each([
    {},
    { name: "dryRun", value: false },
    { name: "kill_switch", value: true },
    { name: "toString", value: 1 },
    { name: "paused", value: "true" },
    { name: "paused", value: true, projectId: 7 },
    { name: "stuckAfterMinutes", value: 4 },
    { name: "stuckAfterMinutes", value: 10.5 },
    { name: "failedTries", value: 11 },
    { name: "failedTries", value: "3" },
    { name: "failedTries", value: 3, projectId: "p1" },
    { name: "dailySpendUsd", value: 0 },
    { name: "dailySpendUsd", value: Number.NaN },
  ])("refuses %j", (fields) => {
    expect(settingChange(fields)).toBeNull();
  });
});

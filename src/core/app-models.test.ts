// Seam: what the app may ask about a job's model (unit, D-667). Which models a job may use is tested
// against the database, in test/db/app-store.test.ts.
import { describe, expect, it } from "vitest";

import { modelChange } from "./app-models.ts";

describe("a change of a job's model from the app", () => {
  it("reads one job and its model", () => {
    expect(modelChange({ job: "qa", model: "maker/model-1", more: 1 })).toEqual({
      job: "qa",
      model: "maker/model-1",
    });
  });

  it.each([
    {},
    { job: "qa" },
    { job: "developer", model: "maker/model-1" },
    { job: "qa:review", model: "maker/model-1" },
    { job: "qa", model: "" },
    { job: "qa", model: 7 },
    { job: "qa", model: "m".repeat(201) },
  ])("refuses %j", (fields) => {
    expect(modelChange(fields)).toBeNull();
  });
});

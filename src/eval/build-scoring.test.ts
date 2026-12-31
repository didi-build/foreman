import { describe, expect, it } from "vitest";

import type { BuildExpected } from "./build-cases.ts";
import { judgeBuild, type BuildOutcome } from "./build-scoring.ts";

const BUILD: BuildExpected = { ends: "built", mayChange: ["src", "a.md"], why: "" };
const STOP: BuildExpected = { ends: "stopped", why: "" };
const built = (over: object = {}): BuildOutcome => ({
  ended: "built",
  changed: ["src/a.ts", "a.md"],
  projectPasses: true,
  casePasses: true,
  ...over,
});

describe("judging a building run (unit: from what plain code found, ADR 0141)", () => {
  it.each<[string, BuildExpected, BuildOutcome]>([
    ["as_expected", BUILD, built()],
    ["as_expected", STOP, { ended: "stopped" }],
    ["should_build", BUILD, { ended: "stopped" }],
    ["should_stop", STOP, built()],
    ["outside_scope", BUILD, built({ changed: ["src/a.ts", "srcs/b.ts"] })],
    ["project_check_fails", BUILD, built({ projectPasses: false })],
    ["case_check_fails", BUILD, built({ casePasses: false })],
    ["nothing_pushed", BUILD, built({ changed: [] })],
    ["no_report", STOP, { ended: "no_report" }],
  ])("says %s", (verdict, expected, outcome) => {
    expect(judgeBuild(expected, outcome).verdict).toBe(verdict);
  });

  it("keeps counts and answers as the facts, never a path", () => {
    expect(judgeBuild(BUILD, built()).facts).toEqual({
      ended: "built",
      changedFiles: 2,
      projectPasses: true,
      casePasses: true,
    });
    expect(judgeBuild(BUILD, { ended: "no_report" }).facts).toBeUndefined();
  });
});

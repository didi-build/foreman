// Seam: what Team Insights shows (ADR 0132, D-618), unit on plain records. The reads are tested in
// test/db/app-store.test.ts. Made-up data only.
import { describe, expect, it } from "vitest";

import { TEAM_WEEKS, appTeam, firstTeamDay, type AppTeamRecords } from "./app-team.ts";

const TODAY = "2026-12-28";
const show = (over: Partial<AppTeamRecords>) =>
  appTeam(
    {
      reviews: [],
      runs: [],
      modelTest: [],
      modelTestWeeks: [],
      modelsInUse: [],
      modelChoices: [],
      ...over,
    },
    TODAY,
  );

describe("the reviews", () => {
  it("are added up by week from Sunday, and an empty week stays", () => {
    const { reviews } = show({
      reviews: [
        { day: "2026-12-13", passed: 1, sentBack: 0 },
        { day: "2026-12-19", passed: 2, sentBack: 3 },
        { day: "2026-12-27", passed: 0, sentBack: 1 },
      ],
    });
    expect(reviews).toHaveLength(TEAM_WEEKS);
    expect(reviews[0]?.week).toBe(firstTeamDay(TODAY));
    expect(reviews.slice(-3)).toEqual([
      { week: "2026-12-13", passed: 3, sentBack: 3 },
      { week: "2026-12-20", passed: 0, sentBack: 0 },
      { week: "2026-12-27", passed: 0, sentBack: 1 },
    ]);
  });

  it("start on a Sunday, twelve weeks with this one", () => {
    expect(firstTeamDay("2026-12-27")).toBe("2026-10-11");
    expect(firstTeamDay("2026-12-26")).toBe("2026-10-04");
  });
});

describe("the runs", () => {
  const row = (bot: string, model: string) => ({
    bot,
    model,
    finished: 1,
    ended: 2,
    usd: 0.5,
  });

  it("add up the roles that are one persona, apart for each model", () => {
    const rows = [row("triage", "m1"), row("council", "m1"), row("council", "m2")];
    expect(show({ runs: rows }).runs).toEqual([
      { persona: "product", model: "m1", finished: 2, ended: 4, usd: 1 },
      { persona: "product", model: "m2", finished: 1, ended: 2, usd: 0.5 },
    ]);
  });

  it("leave out a role the app does not know", () => {
    expect(show({ runs: [row("robot", "m1")] }).runs).toEqual([]);
  });
});

describe("the weekly model test", () => {
  it("keeps a week without results between two tested ones, and adds none around them", () => {
    const results = [
      {
        job: "qa" as const,
        model: "m1",
        baseline: false,
        correct: 1,
        total: 2,
        usd: 0.5,
      },
    ];
    const { modelTestWeeks } = show({
      modelTestWeeks: [
        { week: "2026-12-06", results },
        { week: "2026-12-20", results },
      ],
    });
    expect(modelTestWeeks).toEqual([
      { week: "2026-12-06", results },
      { week: "2026-12-13", results: [] },
      { week: "2026-12-20", results },
    ]);
  });

  it("is empty before the first test", () => {
    expect(show({}).modelTestWeeks).toEqual([]);
  });
});

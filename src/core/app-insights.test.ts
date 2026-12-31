// Seam: what Insights and the developer log show (ADR 0126 slice 3b), unit on plain records. The
// reads are tested in test/db/app-store.test.ts and the route in test/app-server.test.ts. Made-up
// data only.
import { describe, expect, it } from "vitest";

import {
  appInsights,
  firstCostDay,
  type AppInsightRecords,
  type AppReportRow,
  type AppRunRow,
} from "./app-insights.ts";
import { torontoDay } from "./toronto-day.ts";

// 22:30 on 21 December in Toronto.
const NOW = new Date("2026-12-22T03:30:00Z");
const at = (iso: string) => new Date(iso);

const NONE: AppInsightRecords["latest"] = {
  runs: [],
  moves: [],
  deliveries: [],
  scans: [],
};
const NO_USE: AppInsightRecords["usage"] = {
  counted: [],
  deepInfraDays: [],
  hostingBills: [],
  serverUse: [],
};
const NO_TEAM: AppInsightRecords["team"] = {
  reviews: [],
  runs: [],
  modelTest: [],
  modelTestWeeks: [],
  modelsInUse: [],
  modelChoices: [],
};
function show(over: Partial<Omit<AppInsightRecords, "latest">>) {
  return appInsights(
    { costs: [], reports: [], usage: NO_USE, team: NO_TEAM, latest: NONE, ...over },
    NOW,
  );
}
const logOf = (latest: Partial<AppInsightRecords["latest"]>) =>
  appInsights(
    {
      costs: [],
      reports: [],
      usage: NO_USE,
      team: NO_TEAM,
      latest: { ...NONE, ...latest },
    },
    NOW,
  ).log;

const run = (over: Partial<AppRunRow> = {}): AppRunRow => ({
  id: "r1",
  bot: "developer",
  model: "maker/model-1",
  startedAt: at("2026-12-21T15:00:00Z"),
  endedAt: at("2026-12-21T15:12:00Z"),
  outcome: "success",
  turns: 40,
  minutes: 12,
  costUsd: 0.2154,
  title: "Export a note",
  project: "notes",
  ...over,
});

describe("the days", () => {
  it("are Toronto's, seven of them with today", () => {
    expect(torontoDay(NOW)).toBe("2026-12-21");
    expect(firstCostDay("2026-12-21")).toBe("2026-12-15");
    expect(firstCostDay("2027-01-03")).toBe("2026-12-28");
  });
});

describe("costs", () => {
  const row = (day: string, bot: string, usd: number, projectId = "p1") => ({
    day,
    bot,
    usd,
    projectId,
  });

  it("adds up the roles that are one persona, by day and project", () => {
    expect(
      show({
        costs: [
          row("2026-12-21", "council", 0.5),
          row("2026-12-21", "triage", 0.25),
          row("2026-12-21", "council", 1, "p2"),
          row("2026-12-20", "qa", 2),
        ],
      }).costs,
    ).toEqual([
      { day: "2026-12-20", projectId: "p1", persona: "quality", usd: 2 },
      { day: "2026-12-21", projectId: "p1", persona: "product", usd: 0.75 },
      { day: "2026-12-21", projectId: "p2", persona: "product", usd: 1 },
    ]);
  });

  it("keeps the last seven days and no other", () => {
    expect(
      show({
        costs: [
          row("2026-12-14", "qa", 1),
          row("2026-12-15", "qa", 2),
          row("2026-12-22", "qa", 4),
        ],
      }).costs.map(({ usd }) => usd),
    ).toEqual([2]);
  });
});

describe("daily reports", () => {
  const report = (madeAt: string, over: Partial<AppReportRow> = {}): AppReportRow => ({
    madeAt: at(madeAt),
    movedForward: 1,
    waitingForDidi: 0,
    blockingForDidi: 0,
    longestWaitMinutes: 0,
    spentUsd: 0.5,
    scans: 1,
    scansFailed: 0,
    scanFindings: 0,
    scanNewIdeas: 0,
    ...over,
  });

  it("shows the newest check of each day, newest day first", () => {
    const { reports } = show({
      reports: [
        report("2026-12-20T11:00:00Z", { movedForward: 2 }),
        report("2026-12-21T11:00:00Z", { movedForward: 3 }),
        report("2026-12-22T01:00:00Z", { movedForward: 4 }),
      ],
    });
    expect(reports.map(({ day, movedForward }) => [day, movedForward])).toEqual([
      ["2026-12-21", 4],
      ["2026-12-20", 2],
    ]);
  });

  it.each([
    [{ scans: 0 }, "No scan ran"],
    [{ scansFailed: 1 }, "The scan failed"],
    [{}, "Nothing found"],
    [{ scanFindings: 1 }, "1 finding, nothing new"],
    [{ scanFindings: 3, scanNewIdeas: 1 }, "3 findings, 1 new idea filed"],
    [
      { scans: 3, scansFailed: 1, scanFindings: 5, scanNewIdeas: 2 },
      "5 findings, 2 new ideas filed, 1 scan failed",
    ],
  ])("says what the scans found: %o", (over, text) => {
    expect(
      show({ reports: [report("2026-12-21T11:00:00Z", over)] }).reports[0]?.scan,
    ).toBe(text);
  });
});

describe("the developer log", () => {
  it("shows a run with what is known about it", () => {
    expect(logOf({ runs: [run()] })).toEqual([
      {
        id: "run-r1",
        at: "2026-12-21T15:12:00.000Z",
        area: "run",
        level: "ok",
        text: "Developer run finished",
        details: {
          project: "notes",
          item: "Export a note",
          run: "r1",
          model: "maker/model-1",
          outcome: "success",
          turns: "40",
          minutes: "12.0",
          cost: "$0.2154",
        },
      },
    ]);
  });

  it("leaves out of a running one what is not known yet", () => {
    const active = run({
      bot: "qa",
      endedAt: null,
      outcome: null,
      turns: null,
      minutes: null,
      costUsd: null,
      title: null,
    });
    expect(logOf({ runs: [active] })).toMatchObject([
      { at: "2026-12-21T15:00:00.000Z", level: "ok", text: "QA run started" },
    ]);
    expect(logOf({ runs: [active] })[0]?.details).toEqual({
      project: "notes",
      run: "r1",
      model: "maker/model-1",
    });
  });

  it.each([
    ["cancelled", "warning", "Developer run was cancelled"],
    [
      "usage_exhausted",
      "warning",
      "Developer run stopped: the model's usage limit was reached",
    ],
    ["fail", "error", "Developer run failed"],
    ["timeout", "error", "Developer run stopped: out of time"],
    ["budget_exceeded", "error", "Developer run stopped: over its budget"],
  ] as const)("says how a run ended: %s", (outcome, level, text) => {
    expect(logOf({ runs: [run({ outcome })] })).toMatchObject([{ level, text }]);
  });

  it("shows moves, and marks an escalation and a dry run", () => {
    const move = {
      id: "m1",
      title: "Export a note",
      project: "notes",
      fromState: "in_development",
      toState: "in_qa_review",
      mode: "applied",
      at: at("2026-12-21T16:00:00Z"),
    } as const;
    const texts = logOf({
      moves: [
        move,
        { ...move, id: "m2", toState: "escalated_to_didi" },
        { ...move, id: "m3", mode: "dry_run" },
      ],
    }).map(({ level, text }) => [level, text]);
    expect(texts).toEqual([
      ["ok", '"Export a note" is now in QA review'],
      ["warning", '"Export a note" is now escalated to Didi'],
      ["ok", '"Export a note" would now be in QA review'],
    ]);
  });

  it("shows GitHub's deliveries and the scans, everything newest first", () => {
    const delivery = {
      id: "d1",
      eventType: "check_run",
      repository: "example/notes",
      outcome: "recorded",
      reason: null,
      at: at("2026-12-21T16:00:00Z"),
    } as const;
    const log = logOf({
      runs: [run()],
      deliveries: [
        delivery,
        { ...delivery, id: "d2", outcome: "rejected", reason: "bad signature" },
      ],
      scans: [
        {
          id: "s1",
          project: "notes",
          outcome: "failed",
          commitSha: null,
          at: at("2026-12-21T17:00:00Z"),
        },
      ],
    });
    expect(log.map(({ area, level, text }) => [area, level, text])).toEqual([
      ["system", "error", "Scan of notes failed"],
      ["github", "ok", "GitHub sent check run: used"],
      ["github", "warning", "GitHub sent check run: refused"],
      ["run", "ok", "Developer run finished"],
    ]);
    expect(log[2]?.details).toEqual({
      repository: "example/notes",
      delivery: "d2",
      reason: "bad signature",
    });
  });
});

// Seam: unit, plain functions (ADR 0117, D-428, D-430, D-553, O-156). The weekly model test's
// summary for the daily check: per model correct of total runs and cost across the week's passes,
// unsteady cases, the changes since the week before by majority, the 8-week flag, a running Job
// and a failed one. Synthetic Jobs and results only.
import { describe, expect, it } from "vitest";

import { modelEvalSummary, REPLACE_AFTER_WEEKS } from "./model-eval-summary.ts";
import type { ModelEvalJob, ModelEvalResult } from "./store.ts";

const PRO = "deepseek-ai/DeepSeek-V4-Pro-0813";
const KIMI = "moonshotai/Kimi-K2.6";
const OPUS = "claude-opus-5-5";

/** The Sunday `n` weeks after 2026-09-06, as `YYYY-MM-DD`. */
const sunday = (n: number): string =>
  new Date(Date.UTC(2026, 8, 6 + 7 * n)).toISOString().slice(0, 10);

function job(n: number, overrides: Partial<ModelEvalJob> = {}): ModelEvalJob {
  const startedAt = new Date(`${sunday(n)}T07:17:00Z`);
  return {
    id: `job-${n}`,
    weekStart: sunday(n),
    startedAt,
    deadlineAt: new Date(startedAt.getTime() + 3_600_000),
    baseline: false,
    capUsd: 10,
    spentBeforeUsd: 0,
    plan: [],
    recordedBy: "runner",
    end: {
      endedAt: new Date(startedAt.getTime() + 86_400_000),
      outcome: "finished",
      reason: null,
      detail: null,
      spentUsd: 0.3,
    },
    ...overrides,
  };
}

let seq = 0;
function row(
  jobId: string,
  caseId: string,
  model: string,
  outcome: ModelEvalResult["outcome"],
  overrides: Partial<ModelEvalResult> = {},
): ModelEvalResult {
  seq += 1;
  return {
    id: `row-${seq}`,
    jobId,
    seq,
    caseId,
    caseVersion: 1,
    caseSet: "open",
    role: "qa",
    model,
    provider: model === OPUS ? "anthropic" : "deepinfra",
    tier: model === OPUS ? "standard" : "flex",
    baseline: model === OPUS,
    outcome,
    reason:
      outcome === "correct"
        ? "as_expected"
        : outcome === "wrong"
          ? "wrong_verdict"
          : outcome === "skipped"
            ? "cap_reached"
            : "max_turns",
    turns: 3,
    tokens: {},
    costUsd: 0.05,
    serviceTierServed: null,
    minutes: 1,
    providerError: null,
    facts: null,
    rejection: null,
    recordedBy: "runner",
    recordedAt: new Date(0),
    ...overrides,
  };
}

describe("the weekly model test's summary (unit: D-428, D-430, O-156)", () => {
  it("says nothing has run before the first Job", () => {
    expect(modelEvalSummary([], [])).toEqual({
      latest: null,
      previousWeekStart: null,
      newlyWrong: [],
      newlyRight: [],
      unsteady: [],
      replaceCandidates: [],
      running: null,
      failed: null,
    });
  });

  it("gives each model's correct of total and cost for the latest week, with the baseline", () => {
    const j = job(1, { baseline: true, end: { ...job(1).end!, spentUsd: 0.27 } });
    const s = modelEvalSummary(
      [j],
      [
        row(j.id, "qa-a", PRO, "correct"),
        row(j.id, "qa-b", PRO, "wrong"),
        row(j.id, "qa-a", KIMI, "error"),
        row(j.id, "qa-b", KIMI, "skipped", { costUsd: 0 }),
        row(j.id, "qa-a", OPUS, "correct", { costUsd: 0.12 }),
      ],
    );
    expect(s.latest).toEqual({
      weekStart: sunday(1),
      baseline: true,
      passes: 1,
      capUsd: 10,
      costUsd: 0.27,
      runs: 4,
      skipped: 1,
      skippedForTime: 0,
      holdout: [],
      models: [
        {
          model: PRO,
          provider: "deepinfra",
          baseline: false,
          correct: 1,
          total: 2,
          costUsd: 0.1,
        },
        {
          model: KIMI,
          provider: "deepinfra",
          baseline: false,
          correct: 0,
          total: 1,
          costUsd: 0.05,
        },
        {
          model: OPUS,
          provider: "anthropic",
          baseline: true,
          correct: 1,
          total: 1,
          costUsd: 0.12,
        },
      ],
    });
    expect(s.previousWeekStart).toBeNull();
  });

  it("names the cases newly wrong and newly right since the week before, at the same version only", () => {
    const before = job(1);
    const now = job(2);
    const s = modelEvalSummary(
      [before, now],
      [
        row(before.id, "qa-a", PRO, "correct"),
        row(before.id, "qa-b", PRO, "wrong"),
        row(before.id, "qa-c", KIMI, "correct"),
        row(before.id, "qa-d", KIMI, "correct"),
        row(now.id, "qa-a", PRO, "wrong"),
        row(now.id, "qa-b", PRO, "correct"),
        row(now.id, "qa-c", KIMI, "correct"),
        // Its case changed version: not compared.
        row(now.id, "qa-d", KIMI, "wrong", { caseVersion: 2 }),
      ],
    );
    expect(s.previousWeekStart).toBe(sunday(1));
    expect(s.newlyWrong).toEqual([
      { caseId: "qa-a", model: PRO, provider: "deepinfra" },
    ]);
    expect(s.newlyRight).toEqual([
      { caseId: "qa-b", model: PRO, provider: "deepinfra" },
    ]);
  });

  /** A week's pass `p` (from 0): its own Job, started a day after the one before. */
  const pass = (
    n: number,
    p: number,
    overrides: Partial<ModelEvalJob> = {},
  ): ModelEvalJob =>
    job(n, {
      id: `job-${n}-${p}`,
      startedAt: new Date(
        new Date(`${sunday(n)}T07:17:00Z`).getTime() + p * 86_400_000,
      ),
      ...overrides,
    });

  it("counts every started run of the week's passes, and names the unsteady cases (D-553)", () => {
    const passes = [0, 1, 2].map((p) =>
      pass(1, p, { end: { ...job(1).end!, spentUsd: 0.1 } }),
    );
    const [a, b, c] = passes as [ModelEvalJob, ModelEvalJob, ModelEvalJob];
    const s = modelEvalSummary(passes, [
      row(a.id, "qa-a", PRO, "wrong"),
      row(a.id, "qa-b", PRO, "correct"),
      row(b.id, "qa-a", PRO, "correct"),
      row(b.id, "qa-b", PRO, "correct"),
      row(c.id, "qa-a", PRO, "correct"),
      // Skipped at the cap: counted as skipped only.
      row(c.id, "qa-b", PRO, "skipped", { costUsd: 0 }),
      row(a.id, "qa-a", KIMI, "unusable"),
      row(b.id, "qa-a", KIMI, "wrong"),
      // Out of the Job's time (D-556): counted apart from the cap's skips, never as a run.
      row(c.id, "qa-a", KIMI, "skipped", { costUsd: 0, reason: "time_reached" }),
    ]);
    expect(s.latest).toMatchObject({
      passes: 3,
      runs: 7,
      skipped: 1,
      skippedForTime: 1,
      costUsd: 0.3,
    });
    expect(s.latest?.models).toEqual([
      expect.objectContaining({ model: PRO, correct: 4, total: 5 }),
      expect.objectContaining({ model: KIMI, correct: 0, total: 2 }),
    ]);
    // Kimi got qa-a wrong both times: steady, if wrong.
    expect(s.unsteady).toEqual([
      { caseId: "qa-a", model: PRO, provider: "deepinfra", correct: 2, total: 3 },
    ]);
  });

  it("shows the holdout as totals per model and role only, never in the open counts, changes or flags (D-554)", () => {
    const before = job(1);
    const now = job(2);
    const holdout = { caseSet: "holdout" as const };
    const s = modelEvalSummary(
      [before, now],
      [
        row(before.id, "qa-open", PRO, "correct"),
        row(before.id, "qa-sealed", PRO, "correct", holdout),
        row(now.id, "qa-open", PRO, "correct"),
        row(now.id, "qa-sealed", PRO, "wrong", holdout),
        row(now.id, "triage-sealed", PRO, "correct", { ...holdout, role: "triage" }),
        row(now.id, "qa-sealed-2", KIMI, "correct", holdout),
      ],
    );
    expect(s.latest?.models).toEqual([
      expect.objectContaining({ model: PRO, correct: 1, total: 1, costUsd: 0.15 }),
      expect.objectContaining({ model: KIMI, correct: 0, total: 0, costUsd: 0.05 }),
    ]);
    expect(s.latest?.holdout).toEqual([
      {
        model: PRO,
        provider: "deepinfra",
        baseline: false,
        role: "qa",
        correct: 0,
        total: 1,
      },
      {
        model: PRO,
        provider: "deepinfra",
        baseline: false,
        role: "triage",
        correct: 1,
        total: 1,
      },
      {
        model: KIMI,
        provider: "deepinfra",
        baseline: false,
        role: "qa",
        correct: 1,
        total: 1,
      },
    ]);
    // qa-sealed went from right to wrong, but the holdout is never named.
    expect(s.newlyWrong).toEqual([]);
    expect(JSON.stringify(s)).not.toContain("sealed");
  });

  it("compares weeks by each case's majority on a model (D-553)", () => {
    const before = [0, 1, 2].map((p) => pass(1, p));
    const now = [0, 1, 2].map((p) => pass(2, p));
    const runs = (
      jobs: ModelEvalJob[],
      caseId: string,
      outcomes: ModelEvalResult["outcome"][],
    ): ModelEvalResult[] => outcomes.map((o, i) => row(jobs[i]!.id, caseId, PRO, o));
    const s = modelEvalSummary(
      [...before, ...now],
      [
        // 2 of 3, then 1 of 3: newly wrong.
        ...runs(before, "qa-a", ["correct", "correct", "wrong"]),
        ...runs(now, "qa-a", ["wrong", "correct", "wrong"]),
        // 1 of 3, then 3 of 3: newly right.
        ...runs(before, "qa-b", ["wrong", "wrong", "correct"]),
        ...runs(now, "qa-b", ["correct", "correct", "correct"]),
        // 2 of 3 both weeks, with a different miss: no change.
        ...runs(before, "qa-c", ["wrong", "correct", "correct"]),
        ...runs(now, "qa-c", ["correct", "correct", "error"]),
        // Half right is not a majority: 1 of 2, after 2 of 2, is newly wrong.
        ...runs(before, "qa-d", ["correct", "correct"]),
        ...runs(now, "qa-d", ["correct", "wrong"]),
      ],
    );
    expect(s.newlyWrong.map((c) => c.caseId)).toEqual(["qa-a", "qa-d"]);
    expect(s.newlyRight.map((c) => c.caseId)).toEqual(["qa-b"]);
  });

  it("flags a case for replacement only when every run of the 8 weeks was right (D-428, D-553)", () => {
    const weeks = Array.from({ length: REPLACE_AFTER_WEEKS }, (_, i) =>
      [0, 1, 2].map((p) => pass(i + 1, p)),
    );
    const rows = weeks.flatMap((week, w) =>
      week.flatMap((j, p) => [
        row(j.id, "qa-easy", PRO, "correct"),
        // One miss in one pass of one week.
        row(j.id, "qa-mostly", PRO, w === 3 && p === 1 ? "wrong" : "correct"),
      ]),
    );
    expect(modelEvalSummary(weeks.flat(), rows).replaceCandidates).toEqual(["qa-easy"]);
  });

  it("flags a case every tested model got right in each of the last 8 weeks with results (D-428)", () => {
    const jobs = Array.from({ length: REPLACE_AFTER_WEEKS }, (_, i) => job(i + 1));
    const always = jobs.flatMap((j) => [
      row(j.id, "qa-easy", PRO, "correct"),
      row(j.id, "qa-easy", KIMI, "correct"),
    ]);
    // Missed once by one model in the oldest week.
    const once = jobs.flatMap((j, i) => [
      row(j.id, "qa-hard", PRO, "correct"),
      row(j.id, "qa-hard", KIMI, i === 0 ? "wrong" : "correct"),
    ]);
    // Changed version in the third week.
    const edited = jobs.map((j, i) =>
      row(j.id, "qa-new", PRO, "correct", { caseVersion: i < 2 ? 1 : 2 }),
    );
    const s = modelEvalSummary(jobs, [...always, ...once, ...edited]);
    expect(s.replaceCandidates).toEqual(["qa-easy"]);
    // Seven weeks are not enough.
    expect(
      modelEvalSummary(
        jobs.slice(1),
        always.filter((r) => r.jobId !== jobs[0]?.id),
      ).replaceCandidates,
    ).toEqual([]);
  });

  it("says a Job is still running, and a newest Job that failed, after the last finished week", () => {
    const done = job(1);
    const running = job(2, { end: null });
    const s = modelEvalSummary([done, running], [row(done.id, "qa-a", PRO, "correct")]);
    expect(s.running).toEqual({ weekStart: sunday(2), startedAt: running.startedAt });
    expect(s.latest?.weekStart).toBe(sunday(1));
    const lost = job(2, {
      end: {
        endedAt: new Date("2026-09-21T07:17:00Z"),
        outcome: "failed",
        reason: "job_failed",
        detail: "the proxy never answered",
        spentUsd: null,
      },
    });
    expect(modelEvalSummary([done, lost], []).failed).toEqual({
      weekStart: sunday(2),
      startedAt: lost.startedAt,
      reason: "job_failed",
      detail: "the proxy never answered",
    });
    // A failure older than the latest finished week is not shown.
    expect(modelEvalSummary([job(0, { end: lost.end }), done], []).failed).toBeNull();
  });
});

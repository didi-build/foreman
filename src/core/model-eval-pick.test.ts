// Seam: unit, plain functions (ADR 0141, D-671). Which models of the weekly test's setting run for a
// job this week, from the results of earlier weeks. Synthetic data only.
import { describe, expect, it } from "vitest";

import { pickForWeek, type PickInput } from "./model-eval-pick.ts";
import type { EvalCaseRef } from "./model-eval.ts";
import { parseModelCatalog, runPriceOf, type ModelCatalog } from "./routing.ts";
import {
  DEEPSEEK_FLASH as CHEAP,
  DEEPSEEK_PRO as DEAR,
  KIMI as USED,
  SEEDED_MODEL_CATALOG,
} from "./routing-testing.ts";
import type { Json, ModelEvalJob, ModelEvalResult } from "./store.ts";

const CATALOG = parseModelCatalog(SEEDED_MODEL_CATALOG, []) as ModelCatalog;
const CASES: EvalCaseRef[] = ["a", "b"].map((id) => ({ id, role: "qa", version: 2 }));
const USD: Record<string, number> = { [CHEAP]: 0.01, [USED]: 0.05, [DEAR]: 0.2 };
const NOW = "2027-01-17";

const entry = (model: string): PickInput["entries"][number] => ({
  model,
  provider: "deepinfra",
  tier: "flex",
  roles: ["qa"],
});

interface Test {
  week: string;
  /** Right answers of the two cases, by model. */
  right: Record<string, number>;
}

/** The Jobs and results of earlier weeks: one pass a week, each model on both cases. */
function history(
  tests: Test[],
  change: (result: ModelEvalResult) => ModelEvalResult = (r) => r,
): Pick<PickInput, "jobs" | "results"> {
  const jobs = tests.map(({ week, right }): ModelEvalJob => {
    const at = new Date(`${week}T07:00:00Z`);
    return {
      id: week,
      weekStart: week,
      startedAt: at,
      deadlineAt: new Date(at.getTime() + 1),
      baseline: false,
      capUsd: 10,
      spentBeforeUsd: 0,
      plan: Object.keys(right).map((model) => ({
        ...entry(model),
        baseline: false,
        price: runPriceOf(CATALOG.models[model]),
      })) as unknown as Json,
      recordedBy: "test",
      end: null,
    };
  });
  const results = tests.flatMap(({ week, right }) =>
    Object.entries(right).flatMap(([model, count]) =>
      CASES.map((c, i) =>
        change({
          id: `${week}-${model}-${c.id}`,
          jobId: week,
          seq: 1,
          caseId: c.id,
          caseVersion: c.version,
          caseSet: "open",
          role: "qa",
          model,
          provider: "deepinfra",
          tier: "flex",
          baseline: false,
          outcome: i < count ? "correct" : "wrong",
          reason: "test",
          turns: 1,
          tokens: {},
          costUsd: USD[model],
          serviceTierServed: "flex",
          minutes: 1,
          providerError: null,
          facts: null,
          rejection: null,
          recordedBy: "test",
          recordedAt: new Date(`${week}T08:00:00Z`),
        }),
      ),
    ),
  );
  return { jobs, results };
}

const pick = (overrides: Partial<PickInput>) => {
  const { entries, resting } = pickForWeek({
    weekStart: NOW,
    entries: [CHEAP, USED, DEAR].map(entry),
    catalog: CATALOG,
    inUse: { qa: USED },
    cases: CASES,
    jobs: [],
    results: [],
    ...overrides,
  });
  return { runs: entries.map((e) => e.model), rests: resting.map((r) => r.model) };
};

const evenly = (weeks: string[]): Test[] =>
  weeks.map((week) => ({ week, right: { [CHEAP]: 1, [USED]: 2, [DEAR]: 2 } }));
const LOST = ["2026-12-27", "2027-01-03", "2027-01-10"];

describe("the week's models for a job (unit: D-671)", () => {
  it("tests every model once, to see where it belongs", () => {
    expect(pick({})).toEqual({ runs: [CHEAP, USED, DEAR], rests: [] });
  });

  it("runs the model in use and the cheaper one weekly, and the dearer one once a month", () => {
    expect(pick(history(evenly(["2027-01-10"]))).runs).toEqual([CHEAP, USED]);
    expect(pick(history(evenly(["2026-12-27"]))).runs).toEqual([CHEAP, USED, DEAR]);
  });

  it("plans the same for each pass of a week, whatever this week's runs said", () => {
    expect(pick(history(evenly([NOW]))).runs).toEqual([CHEAP, USED, DEAR]);
  });

  it("rests a model that lost three tests in a row to one cheaper model, also when level", () => {
    expect(pick(history(evenly(LOST)))).toEqual({ runs: [CHEAP, USED], rests: [DEAR] });
    expect(pick(history(evenly(LOST.slice(1)))).rests).toEqual([]);
  });

  it("does not rest a model that did better in one of the three", () => {
    const tests = evenly(LOST);
    tests[1].right[USED] = 1;
    expect(pick(history(tests)).rests).toEqual([]);
  });

  it("never rests the model in use, even when a cheaper one does as well", () => {
    const tests = LOST.map((week) => ({ week, right: { [CHEAP]: 2, [USED]: 2 } }));
    const { runs, rests } = pick(history(tests));
    expect(runs).toContain(USED);
    expect(rests).toEqual([]);
  });

  it.each<[string, () => Partial<PickInput>]>([
    [
      "a case changes",
      () => ({
        ...history(evenly(LOST)),
        cases: CASES.map((c) => ({ ...c, version: 3 })),
      }),
    ],
    [
      "a case is added",
      () => ({
        ...history(evenly(LOST)),
        cases: [...CASES, { id: "c", role: "qa", version: 1 }],
      }),
    ],
    [
      "its price changes",
      () => {
        const catalog = structuredClone(CATALOG);
        const price = catalog.models[DEAR].pricePerMTok.flex;
        if (price) price.output += 1;
        return { ...history(evenly(LOST)), catalog };
      },
    ],
  ])("tests a resting model again when %s", (_label, input) => {
    const { runs, rests } = pick(input());
    expect(runs).toContain(DEAR);
    expect(rests).toEqual([]);
  });

  it("does not count a test that the cap or the time cut short", () => {
    const cut = history(evenly(["2027-01-10"]), (r) =>
      r.model === DEAR && r.caseId === "b" ? { ...r, outcome: "skipped" } : r,
    );
    expect(pick(cut).runs).toContain(DEAR);
  });

  it("reads a price whatever order the store keeps its fields in", () => {
    const { jobs, results } = history(evenly(["2027-01-10"]));
    const turned = (value: unknown): unknown =>
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value)
              .reverse()
              .map(([k, v]) => [k, turned(v)]),
          )
        : Array.isArray(value)
          ? value.map(turned)
          : value;
    const stored = jobs.map((job) => ({ ...job, plan: turned(job.plan) as Json }));
    expect(pick({ jobs: stored, results }).runs).toEqual([CHEAP, USED]);
  });
});

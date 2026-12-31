// Seam: unit, a repo guard across the boundary ADR 0101 draws (O-155, O-156). The core cannot
// import the test job's image code, so the runner's check of the job's result
// (src/core/model-eval-result.ts) is the image's contract written again. This holds the two to
// the same reason codes, bounds and answers, field by field; it holds the runner's plan to what
// the image's plan reader and its bot files accept; the runner's run count to the image's own
// order; and the runner's case list, read the way a flow reads it, to the image's case loader.
// Since ADR 0119 slice 6e a Council run's facts also name its discussion's cast and pull-ins, by
// persona id only, and a refused discussion has its own code, `discussion_rejected`; both checks
// still take a Council run's facts with neither, as a test image from before slice 6e gives them
// until slice 6f pins the new one; every role's largest facts stay within the 2,048 bytes the
// results table takes (migration 0027). Since D-494 a refused discussion also names the rule it
// broke, from the same list in both checks, and both still take a refused discussion with none,
// as a test image from before D-494 gives it.
import { describe, expect, it } from "vitest";

import { readBotFiles } from "../src/adapters/contracts-file/bot-files.ts";
import {
  EVAL_CASE_FILE,
  EVAL_CASE_ID,
  EVAL_CASES_DIR,
  readEvalCaseList,
} from "../src/adapters/contracts-file/eval-case-list.ts";
import { checkPlan, parsePlan } from "../src/agent-images/eval/plan.ts";
import {
  EVAL_RESULT_LOG_BYTES as IMAGE_LOG_BYTES,
  FACT_PATH,
  MAX_CAST,
  MAX_FINDING_PATHS,
  MAX_PULL_IN_FACTS,
  MAX_PLAN_ENTRIES as IMAGE_MAX_PLAN_ENTRIES,
  MAX_RUNS,
  OUTCOMES,
  REASONS,
  checkEvalResult,
} from "../src/agent-images/eval/result.ts";
import { DISCUSSION_REJECTIONS } from "../src/eval/scoring.ts";
import { RUNS_PER_CASE, plannedRuns } from "../src/agent-images/eval/week.ts";
import { MODEL_ID, RUN_ID } from "../src/agent-images/shared/settings.ts";
import { CASE_FILE, CASE_ID, CASES_DIR, loadCases } from "../src/eval/cases.ts";
import {
  EVAL_MAX_RUNS,
  EVAL_RUNS_PER_CASE,
  MAX_PLAN_ENTRIES,
  evalSizing,
  jobPlan,
  parseModelEvalSettings,
  weekPlan,
} from "../src/core/model-eval.ts";
import {
  EVAL_OUTCOMES,
  EVAL_REASONS,
  EVAL_REJECTIONS,
  EVAL_RESULT_BOUNDS,
  EVAL_RESULT_LOG_BYTES,
  readEvalJobResult,
} from "../src/core/model-eval-result.ts";
import { parseModelCatalog } from "../src/core/routing.ts";
import {
  SEEDED_MODEL_CATALOG,
  SEEDED_MODEL_EVAL,
} from "../src/core/routing-testing.ts";
import { CHAT_ACTS } from "../src/core/eval-facts.ts";
import { rehearsalLimits } from "../src/eval/testing.ts";

const tokens = () => ({
  uncachedInput: 10,
  cachedInput: 0,
  cacheWriteInput: 0,
  output: 5,
});

/** A valid result line's `structured` of every outcome and role. */
function valid(): Record<string, unknown> {
  return structuredClone({
    evalResult: 1,
    runId: "70000000-0000-4000-8000-000000000001",
    capUsd: 10,
    spentBeforeUsd: 0.5,
    runs: [
      {
        caseId: "qa-truncate-off-by-one",
        caseVersion: 1,
        role: "qa",
        model: "moonshotai/Kimi-K2.6",
        provider: "deepinfra",
        tier: "flex",
        outcome: "correct",
        reason: "as_expected",
        turns: 7,
        tokens: tokens(),
        costUsd: 0.02,
        serviceTierServed: "mixed",
        minutes: 2.5,
        facts: {
          verdict: "fail",
          findingPaths: ["src/truncate.ts", "test/truncate.test.ts"],
        },
      },
      {
        caseId: "triage-helper-then-page",
        caseVersion: 1,
        role: "triage",
        model: "moonshotai/Kimi-K2.6",
        provider: "deepinfra",
        tier: "flex",
        outcome: "wrong",
        reason: "wrong_blocked_by",
        turns: 2,
        tokens: tokens(),
        costUsd: 0.01,
        serviceTierServed: "flex",
        minutes: 1,
        facts: { itemCount: 2 },
      },
      {
        caseId: "council-product-decision",
        caseVersion: 1,
        role: "council",
        model: "moonshotai/Kimi-K2.6",
        provider: "deepinfra",
        tier: "flex",
        outcome: "correct",
        reason: "as_expected",
        turns: 1,
        tokens: tokens(),
        costUsd: 0.01,
        serviceTierServed: "flex",
        minutes: 0.5,
        facts: {
          outcome: "cannot_resolve",
          changesProductDirection: true,
          passesGate: false,
          cast: ["developer", "quality"],
          pullIns: [{ persona: "designer", by: "developer" }],
        },
      },
      {
        caseId: "council-answer-in-plan",
        caseVersion: 1,
        role: "council",
        model: "moonshotai/Kimi-K2.6",
        provider: "deepinfra",
        tier: "flex",
        outcome: "unusable",
        reason: "answer_rejected",
        turns: 1,
        tokens: tokens(),
        costUsd: 0,
        serviceTierServed: null,
        minutes: 0.2,
      },
      {
        caseId: "qa-slugify-pass",
        caseVersion: 1,
        role: "qa",
        model: "moonshotai/Kimi-K2.6",
        provider: "deepinfra",
        tier: "flex",
        outcome: "error",
        reason: "provider_error",
        turns: 0,
        tokens: tokens(),
        costUsd: 0,
        serviceTierServed: null,
        minutes: 0,
        providerError: { status: null, type: "" },
      },
    ],
    totals: {
      spentUsd: 0.04,
      runs: 5,
      skipped: 0,
      models: [
        {
          model: "moonshotai/Kimi-K2.6",
          provider: "deepinfra",
          runs: 5,
          correct: 2,
          costUsd: 0.04,
        },
      ],
    },
  });
}

type Edit = (r: Record<string, unknown>) => void;
const runAt = (r: Record<string, unknown>, i: number) =>
  (r.runs as Record<string, unknown>[])[i] as Record<string, unknown>;

/** Changes the two checks must refuse alike, or take alike. */
const answered =
  (role: string, facts: unknown, over: object = {}): Edit =>
  (r) =>
    Object.assign(runAt(r, 0), { role, facts, ...over });
const BUILT = {
  ended: "built",
  changedFiles: 2,
  projectPasses: true,
  casePasses: true,
};
const EDITS: [string, Edit][] = [
  ["a chat turn", answered("chat", { speaker: "product", acts: ["show_work"] })],
  ["a building run that built", answered("designer", BUILT)],
  ["a building run that stopped", answered("platform", { ended: "stopped" })],
  [
    "a building run whose checks fail",
    answered(
      "developer",
      { ...BUILT, casePasses: false },
      { outcome: "wrong", reason: "case_check_fails" },
    ),
  ],
  ["a chat turn of nobody", answered("chat", { speaker: "didi", acts: [] })],
  ["a chat act nobody knows", answered("chat", { speaker: "product", acts: ["sing"] })],
  [
    "a chat turn's words",
    answered("chat", { speaker: "product", acts: [], text: "x" }),
  ],
  [
    "a building run that built nothing",
    answered("developer", { ...BUILT, changedFiles: 0 }),
  ],
  [
    "chat facts on a building run",
    answered("developer", { speaker: "product", acts: [] }),
  ],
  ["nothing", () => undefined],
  ["no totals", (r) => delete r.totals],
  ["an extra field", (r) => (r.note = "x")],
  ["evalResult 2", (r) => (r.evalResult = 2)],
  ["a run id with capitals", (r) => (r.runId = "Run-1")],
  ["a run id of 41 characters", (r) => (r.runId = "a".repeat(41))],
  ["cap 0", (r) => (r.capUsd = 0)],
  ["spent before -1", (r) => (r.spentBeforeUsd = -1)],
  ["runs not a list", (r) => (r.runs = {})],
  ["a role of writer", (r) => (runAt(r, 0).role = "writer")],
  ["an unknown outcome", (r) => (runAt(r, 0).outcome = "great")],
  ["a reason of another outcome", (r) => (runAt(r, 0).reason = "answer_rejected")],
  ["a reason with a capital", (r) => (runAt(r, 0).reason = "As_expected")],
  ["a case id with a slash", (r) => (runAt(r, 0).caseId = "qa/x")],
  ["a case version 0", (r) => (runAt(r, 0).caseVersion = 0)],
  ["a model with a space", (r) => (runAt(r, 0).model = "a model")],
  ["a provider with capitals", (r) => (runAt(r, 0).provider = "DeepInfra")],
  ["a tier of cheap", (r) => (runAt(r, 0).tier = "cheap")],
  ["turns 1.5", (r) => (runAt(r, 0).turns = 1.5)],
  [
    "a token count missing",
    (r) => delete (runAt(r, 0).tokens as Record<string, unknown>).output,
  ],
  ["a served tier of fast", (r) => (runAt(r, 0).serviceTierServed = "fast")],
  ["minutes NaN", (r) => (runAt(r, 0).minutes = Number.NaN)],
  ["facts on an unusable answer", (r) => (runAt(r, 3).facts = { itemCount: 1 })],
  ["no facts on a correct answer", (r) => delete runAt(r, 0).facts],
  [
    "QA facts with a dot path",
    (r) => (runAt(r, 0).facts = { verdict: "fail", findingPaths: ["./a"] }),
  ],
  [
    "QA facts with six paths",
    (r) =>
      (runAt(r, 0).facts = {
        verdict: "fail",
        findingPaths: ["a", "b", "c", "d", "e", "f"],
      }),
  ],
  [
    "QA facts with an extra field",
    (r) => (runAt(r, 0).facts = { verdict: "fail", findingPaths: [], note: "x" }),
  ],
  ["Triage facts of 1001 items", (r) => (runAt(r, 1).facts = { itemCount: 1001 })],
  [
    "Council facts with a flag that is a string",
    (r) =>
      (runAt(r, 2).facts = {
        outcome: "resolve",
        changesProductDirection: "no",
        passesGate: false,
        cast: [],
        pullIns: [],
      }),
  ],
  [
    "Council facts with no cast and no pull-ins, as before slice 6e",
    (r) =>
      (runAt(r, 2).facts = {
        outcome: "resolve",
        changesProductDirection: false,
        passesGate: false,
      }),
  ],
  [
    "Council facts with a cast and no pull-ins",
    (r) => delete (runAt(r, 2).facts as Record<string, unknown>).pullIns,
  ],
  [
    "Council facts with pull-ins and no cast",
    (r) => delete (runAt(r, 2).facts as Record<string, unknown>).cast,
  ],
  [
    "Council facts with a cast of five",
    (r) =>
      ((runAt(r, 2).facts as Record<string, unknown>).cast = [
        "product",
        "developer",
        "designer",
        "quality",
        "platform",
      ]),
  ],
  [
    "Council facts with a cast entry that is not a persona",
    (r) => ((runAt(r, 2).facts as Record<string, unknown>).cast = ["the CTO"]),
  ],
  [
    "Council facts with three pull-ins",
    (r) =>
      ((runAt(r, 2).facts as Record<string, unknown>).pullIns = Array.from(
        { length: 3 },
        () => ({ persona: "designer", by: "developer" }),
      )),
  ],
  [
    "Council facts with a pull-in's reason",
    (r) =>
      ((runAt(r, 2).facts as Record<string, unknown>).pullIns = [
        { persona: "designer", by: "developer", reason: "How it reads." },
      ]),
  ],
  [
    "Council facts with a pull-in by no persona",
    (r) =>
      ((runAt(r, 2).facts as Record<string, unknown>).pullIns = [
        { persona: "designer", by: "didi" },
      ]),
  ],
  [
    "a discussion refused with facts",
    (r) => {
      runAt(r, 3).facts = runAt(r, 2).facts;
      runAt(r, 3).reason = "discussion_rejected";
    },
  ],
  [
    "a discussion refused, unusable",
    (r) => (runAt(r, 3).reason = "discussion_rejected"),
  ],
  [
    "a discussion refused, with the rule it broke",
    (r) => {
      runAt(r, 3).reason = "discussion_rejected";
      runAt(r, 3).rejection = "missing_view";
    },
  ],
  [
    "a discussion refused, ended early",
    (r) => {
      runAt(r, 3).reason = "discussion_rejected";
      runAt(r, 3).rejection = "too_many_refused_pull_ins";
    },
  ],
  [
    "a discussion refused, with an unknown rule",
    (r) => {
      runAt(r, 3).reason = "discussion_rejected";
      runAt(r, 3).rejection = "bad_vibes";
    },
  ],
  ["a rejection on an answer rejected", (r) => (runAt(r, 3).rejection = "chair_view")],
  ["a rejection on a correct answer", (r) => (runAt(r, 2).rejection = "missing_view")],
  ["a run of a holdout case (D-554)", (r) => (runAt(r, 1).caseSet = "holdout")],
  ["a run of an open case", (r) => (runAt(r, 1).caseSet = "open")],
  ["a run of a case in no known set", (r) => (runAt(r, 1).caseSet = "sealed")],
  [
    "a run without its case's set, from before D-554",
    (r) => delete runAt(r, 1).caseSet,
  ],
  [
    "a provider error with a message",
    (r) => (runAt(r, 4).providerError = { status: 500, type: "x", message: "m" }),
  ],
  [
    "a provider error type with a dash",
    (r) => (runAt(r, 4).providerError = { status: 500, type: "rate-limit" }),
  ],
  [
    "a provider error status 600",
    (r) => (runAt(r, 4).providerError = { status: 600, type: "x" }),
  ],
  ["no provider error on one", (r) => delete runAt(r, 4).providerError],
  [
    "totals' skipped off by one",
    (r) => ((r.totals as Record<string, unknown>).skipped = 1),
  ],
  [
    "thirteen model totals",
    (r) =>
      ((r.totals as Record<string, unknown>).models = Array.from(
        { length: 13 },
        () => ((r.totals as Record<string, unknown>).models as unknown[])[0],
      )),
  ],
  ["301 runs", (r) => (r.runs = Array.from({ length: 301 }, () => runAt(r, 3)))],
];

/** What a check said: taken, or its message. */
function verdict(check: (value: unknown) => unknown, value: unknown): string {
  try {
    check(value);
    return "taken";
  } catch (error) {
    return (error as Error).message;
  }
}

describe("the runner's check and the image's check of the test job's result (unit: O-155, O-156)", () => {
  it("have the same outcomes, reason codes with their outcomes, bounds and log size", () => {
    expect([...EVAL_OUTCOMES]).toEqual([...OUTCOMES]);
    expect(EVAL_REASONS).toEqual(REASONS);
    expect(EVAL_RESULT_BOUNDS.maxRuns).toBe(MAX_RUNS);
    expect(EVAL_RESULT_BOUNDS.maxPlanEntries).toBe(IMAGE_MAX_PLAN_ENTRIES);
    expect(EVAL_RESULT_BOUNDS.maxFindingPaths).toBe(MAX_FINDING_PATHS);
    expect(EVAL_RESULT_BOUNDS.maxCast).toBe(MAX_CAST);
    expect(EVAL_RESULT_BOUNDS.maxPullIns).toBe(MAX_PULL_IN_FACTS);
    // A refused discussion is unusable in both, and the table's reason form takes the code.
    expect(EVAL_REASONS.discussion_rejected).toBe("unusable");
    expect(REASONS.discussion_rejected).toBe("unusable");
    expect(/^[a-z_]{1,40}$/.test("discussion_rejected")).toBe(true);
    // The same rejection codes, each in the form migration 0034 takes (D-494).
    expect([...EVAL_REJECTIONS]).toEqual([...DISCUSSION_REJECTIONS]);
    for (const code of EVAL_REJECTIONS) expect(code).toMatch(/^[a-z_]{1,40}$/);
    expect(EVAL_RESULT_LOG_BYTES).toBe(IMAGE_LOG_BYTES);
    expect(EVAL_MAX_RUNS).toBe(MAX_RUNS);
    expect(MAX_PLAN_ENTRIES).toBe(IMAGE_MAX_PLAN_ENTRIES);
    expect(EVAL_RUNS_PER_CASE).toBe(RUNS_PER_CASE);
  });

  /** Edits both checks take: every other edit is refused by both. */
  const TAKEN = new Set([
    "nothing",
    "a chat turn",
    "a building run that built",
    "a building run that stopped",
    "a building run whose checks fail",
    "a discussion refused, unusable",
    "a discussion refused, with the rule it broke",
    "a discussion refused, ended early",
    "Council facts with no cast and no pull-ins, as before slice 6e",
    "a run of a holdout case (D-554)",
    "a run of an open case",
    "a run without its case's set, from before D-554",
  ]);

  it.each(EDITS)("give the same answer for %s", (_label, edit) => {
    const value = valid();
    edit(value);
    const image = verdict(checkEvalResult, structuredClone(value));
    const runner = verdict(readEvalJobResult, structuredClone(value));
    expect(runner).toBe(image);
    if (TAKEN.has(_label)) expect(runner).toBe("taken");
    else expect(runner).not.toBe("taken");
  });

  it("keep every role's largest facts within the 2,048 bytes the results table takes, as Postgres writes jsonb", () => {
    // Postgres's text form of jsonb puts a space after each colon and comma; this is wider.
    const asStored = (facts: unknown) =>
      Buffer.byteLength(JSON.stringify(facts).replace(/([:,])/g, "$1 "), "utf8");
    const path = `${"a".repeat(99)}/${"b".repeat(100)}`;
    // Each role's largest facts, on the valid result's run of that role (QA, Triage, the Council).
    const largest: [number, unknown, string?][] = [
      [
        0,
        {
          verdict: "fail",
          findingPaths: Array.from({ length: MAX_FINDING_PATHS }, () => path),
        },
      ],
      [1, { itemCount: EVAL_RESULT_BOUNDS.maxItemCount }],
      [
        2,
        {
          outcome: "cannot_resolve",
          changesProductDirection: false,
          passesGate: false,
          cast: ["developer", "designer", "quality"].slice(0, MAX_CAST),
          pullIns: Array.from({ length: MAX_PULL_IN_FACTS }, () => ({
            persona: "developer",
            by: "developer",
          })),
        },
      ],
      [0, { speaker: "developer", acts: [...CHAT_ACTS] }, "chat"],
      [0, { ...BUILT, changedFiles: 100_000, projectPasses: false }, "designer"],
    ];
    for (const [at, facts, role] of largest) {
      const value = valid();
      runAt(value, at).facts = facts;
      if (role !== undefined) runAt(value, at).role = role;
      expect(verdict(readEvalJobResult, structuredClone(value))).toBe("taken");
      expect(verdict(checkEvalResult, value)).toBe("taken");
      expect(asStored(facts)).toBeLessThanOrEqual(2048);
    }
  });

  it("read a valid result into the same value", () => {
    expect(readEvalJobResult(valid())).toEqual(checkEvalResult(valid()));
  });

  it("use the same forms for ids, models and finding paths", () => {
    expect(EVAL_CASE_ID.source).toBe(CASE_ID.source);
    for (const id of [
      "deepseek-ai/DeepSeek-V4.1-Flash-1017",
      "claude-opus-5-5",
      "a b",
      "x/y/z",
    ]) {
      const value = valid();
      runAt(value, 0).model = id;
      expect(verdict(readEvalJobResult, value) === "taken").toBe(MODEL_ID.test(id));
    }
    expect(RUN_ID.test("70000000-0000-4000-8000-000000000001")).toBe(true);
    expect(FACT_PATH.test("src/truncate.ts")).toBe(true);
  });
});

describe("the runner's plan, sizes and cases against the image's (unit: O-155, O-156)", () => {
  const problems: string[] = [];
  const settings = parseModelEvalSettings(SEEDED_MODEL_EVAL, problems);
  const catalog = parseModelCatalog(SEEDED_MODEL_CATALOG, problems);
  if (!settings || !catalog) throw new Error(problems.join("; "));
  const bots = readBotFiles();
  const baseUrls = {
    deepinfra: "http://10.245.0.10:8080/deepinfra",
    anthropic: "http://10.245.0.10:8080/anthropic",
  };

  it("hands the job a plan its reader and the bot files take, Claude's baseline included", () => {
    for (const baseline of [false, true]) {
      const { entries } = weekPlan(settings, catalog, baseline);
      const plan = parsePlan(JSON.stringify(jobPlan(entries)));
      expect(() => checkPlan(plan, bots, baseUrls)).not.toThrow();
      expect(plan.map((e) => e.model)).toEqual(entries.map((e) => e.model));
    }
  });

  it("counts the runs the job makes, over the set's real cases", () => {
    const cases = loadCases();
    const refs = readEvalCaseList();
    expect(refs).toEqual(
      cases.map((c) => ({ id: c.id, role: c.role, version: c.version })),
    );
    for (const baseline of [false, true]) {
      const { entries } = weekPlan(settings, catalog, baseline);
      const plan = parsePlan(JSON.stringify(jobPlan(entries)));
      const sizing = evalSizing(refs, entries, rehearsalLimits, {
        flexCapacityRetries: 3,
        maxRejectedModelRequests: 6,
      });
      expect(sizing?.runs).toBe(plannedRuns(cases, plan).length);
    }
  });

  it("reads the cases where the loader does", () => {
    expect(EVAL_CASES_DIR).toBe(CASES_DIR);
    expect(EVAL_CASE_FILE).toBe(CASE_FILE);
  });
});

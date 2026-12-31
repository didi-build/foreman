// Which of the weekly test's models run for which job this week (ADR 0141, D-671). Didi: the week
// compares the model in use with cheaper ones, the month looks at the dearer ones, and a model that
// keeps losing to a cheaper one is not tested again. Plain logic over the stored results.
//
// For each job, a model of the setting runs
// - every week when it is the job's model in use, when it has no full test yet, or when its runs
//   cost no more than those of the model in use;
// - once a month otherwise, in the first week that starts in the month;
// - not at all while it rests: in its last RESTS_AFTER full tests, one and the same cheaper model
//   got at least as many right each time.
//
// A test is a week's runs of one model on one job. It is full when it holds every case of today's
// set at today's version, at today's catalog price. So a new case, an edited one or a new price
// starts a model's history again, and a new version of a model has its own id and no history.
//
// Costs are what the runs really cost, not the catalog's prices: how much a model reads and writes
// for a job matters as much. Only earlier weeks count, so a week's passes all have one plan.
import type { EvalCaseRef, EvalRole, StoredPlanEntry } from "./model-eval.ts";
import { runPriceOf, type ModelCatalog, type RunPrice } from "./routing.ts";
import type { ModelEvalJob, ModelEvalResult, ServiceTier } from "./store.ts";

/** How many tests in a row a model loses to a cheaper one before it rests. */
export const RESTS_AFTER = 3;

export interface PickInput {
  /** The Sunday of the week to plan. */
  weekStart: string;
  entries: readonly EvalPick[];
  catalog: ModelCatalog;
  /** The model each job uses now. A job without one has only new and monthly models. */
  inUse: Readonly<Partial<Record<EvalRole, string>>>;
  cases: readonly EvalCaseRef[];
  jobs: readonly ModelEvalJob[];
  results: readonly ModelEvalResult[];
}

/** One model of the setting with the jobs it is meant for. */
export type EvalPick = Pick<StoredPlanEntry, "model" | "provider" | "tier" | "roles">;

/** One full test: a week's runs of one model on one job. */
interface FullTest {
  weekStart: string;
  /** Right answers as a share of its runs. */
  right: number;
  usdPerRun: number;
}

interface Contender extends Omit<EvalPick, "roles"> {
  /** Oldest first. */
  tests: FullTest[];
}

/** Whether two prices are the same, whatever order a store keeps their fields in. */
function samePrice(a: RunPrice, b: RunPrice): boolean {
  const flat = ({ tiers, pricePerMTok }: RunPrice): string =>
    JSON.stringify([
      [...tiers].sort(),
      Object.entries(pricePerMTok)
        .map(([tier, price]) => [tier, Object.entries(price).sort()])
        .sort(),
    ]);
  return flat(a) === flat(b);
}

/** The full tests of one model on one job, before the week to plan (see above). */
function fullTests(
  input: PickInput,
  entry: Omit<EvalPick, "roles">,
  role: EvalRole,
): FullTest[] {
  const { cases, catalog, jobs, results, weekStart } = input;
  const listed = Object.hasOwn(catalog.models, entry.model)
    ? catalog.models[entry.model]
    : undefined;
  if (!listed) return [];
  const price = runPriceOf(listed);
  const paid = (job: ModelEvalJob): boolean =>
    Array.isArray(job.plan) &&
    (
      job.plan as unknown as { model: string; tier: ServiceTier; price: RunPrice }[]
    ).some(
      (planned) =>
        planned.model === entry.model &&
        planned.tier === entry.tier &&
        samePrice(planned.price, price),
    );
  const weekOf = new Map(
    jobs
      .filter((job) => job.weekStart < weekStart && paid(job))
      .map((job) => [job.id, job.weekStart]),
  );
  const today = new Map(
    cases.filter((c) => c.role === role).map((c) => [c.id, c.version]),
  );
  const weeks = new Map<string, ModelEvalResult[]>();
  for (const result of results) {
    const week = weekOf.get(result.jobId);
    if (
      week === undefined ||
      result.model !== entry.model ||
      result.role !== role ||
      result.outcome === "skipped" ||
      today.get(result.caseId) !== result.caseVersion
    ) {
      continue;
    }
    weeks.set(week, [...(weeks.get(week) ?? []), result]);
  }
  return [...weeks]
    .filter(([, runs]) => new Set(runs.map((run) => run.caseId)).size === today.size)
    .map(([week, runs]) => ({
      weekStart: week,
      right: runs.filter((run) => run.outcome === "correct").length / runs.length,
      usdPerRun: runs.reduce((sum, run) => sum + run.costUsd, 0) / runs.length,
    }))
    .sort((a, b) => a.weekStart.localeCompare(b.weekStart));
}

/** Whether one cheaper model did at least as well in each of the model's last tests. */
function rests(model: Contender, others: readonly Contender[]): boolean {
  const last = model.tests.slice(-RESTS_AFTER);
  if (last.length < RESTS_AFTER) return false;
  return others.some((other) =>
    last.every((test) => {
      const same = other.tests.find((t) => t.weekStart === test.weekStart);
      return (
        same !== undefined &&
        same.usdPerRun < test.usdPerRun &&
        same.right >= test.right
      );
    }),
  );
}

/** Whether the model's runs cost no more than those of the model in use, by each one's last test. */
function costsNoMore(model: Contender, used: Contender | undefined): boolean {
  const own = model.tests.at(-1);
  const theirs = used?.tests.at(-1);
  // Nothing to compare with yet.
  if (!own || !theirs) return true;
  return own.usdPerRun <= theirs.usdPerRun;
}

const monthOf = (weekStart: string): string => weekStart.slice(0, 7);

export interface PickedWeek {
  /** The setting's models with the jobs they run this week, in the setting's order. */
  entries: EvalPick[];
  /** The jobs each model rests from. */
  resting: { model: string; role: EvalRole }[];
}

/** Which models run for which job in the week (see above). */
export function pickForWeek(input: PickInput): PickedWeek {
  const picked = new Map<EvalPick, EvalRole[]>(input.entries.map((e) => [e, []]));
  const resting: PickedWeek["resting"] = [];
  for (const role of new Set(input.entries.flatMap((e) => e.roles))) {
    const contenders = input.entries
      .filter((entry) => entry.roles.includes(role))
      .map((entry) => ({ entry, ...entry, tests: fullTests(input, entry, role) }));
    const used = contenders.find((c) => c.model === input.inUse[role]);
    for (const contender of contenders) {
      const last = contender.tests.at(-1);
      const others = contenders.filter((c) => c !== contender);
      if (contender !== used && rests(contender, others)) {
        resting.push({ model: contender.model, role });
        continue;
      }
      const isDue =
        last === undefined || monthOf(last.weekStart) !== monthOf(input.weekStart);
      if (contender === used || costsNoMore(contender, used) || isDue) {
        picked.get(contender.entry)?.push(role);
      }
    }
  }
  return {
    entries: [...picked].flatMap(([entry, roles]) =>
      roles.length === 0 ? [] : [{ ...entry, roles }],
    ),
    resting,
  };
}

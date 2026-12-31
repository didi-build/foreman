// The week's runs (ADR 0117, D-432): every planned case on every plan entry that covers its role,
// in a fixed order, each run as a real run of its role would go and scored by the runner's own
// checks, inside the week's dollar cap.
//
// - **Order.** Cases in id order, then the plan's entries in order, `RUNS_PER_CASE` runs each.
// - **Each run** gets its task from the runner's builders (`buildCaseRun`, src/eval/inputs.ts)
//   and the Messages API image's frame (`qaReviewFrame`, `structuredFrame`, or for the Council
//   its discussion, below), so QA reads the case's tree with its three read-only tools. Its turn,
//   minute and dollar limits are its role's bot file's, and how its provider takes the answer and
//   a cache key is the bot file's `messages_api` for that provider (O-152), exactly as a real run
//   gets them. It runs the image's loop (`runLoop`) against the provider's address on the job's
//   egress proxy with the placeholder credential; the proxy adds the key, its request ceiling and
//   429 count, and reads the served tier (D-423). The run's id is its `prompt_cache_key` where
//   the provider takes one.
// - **The cap.** The week's spend starts at what earlier runs of the week spent. Before each run,
//   once the spend has reached the cap, the run is recorded as `skipped` (`cap_reached`) and never
//   starts. Otherwise its dollar limit is the smaller of its bot file's and what is left of the
//   cap. The loop stops before a request once a run's cost has reached its limit, so the week
//   passes the cap by at most one request.
// - **The minute limit** is also the run's deadline: past it, the request in flight is aborted
//   and the run ends as `error` (`max_minutes`), as a real run's Job deadline ends it.
// - **The Job's run time** (D-562). When the Job gives one (`runMinutes`), a run starts only while
//   its whole minute limit still fits in what is left of it, counted from the week's start. A
//   run that no longer fits is recorded as `skipped` (`time_reached`) and never starts, so the
//   Job's deadline never cuts a run off and the result line is always written. Runs usually end
//   far inside their limits, so a skip happens only on a slow week, and only to the last runs.
// - **The Council** (ADR 0119 slice 6e): each case runs as one discussion through the Messages
//   API image's own `runDiscussion`, on the cast its task carries (src/eval/inputs.ts), exactly as
//   a real Council run does: one model call per persona of the cast, then Product's answer, every
//   call on the run's one budget of turns, minutes and dollars. The answer is scored with the
//   discussion's record beside it. A discussion that ends with a view call that gave no view, or
//   with more refused pull-ins than its record holds, is the model's failure to hold the
//   discussion, so it scores `discussion_rejected` (unusable) with no facts; a chair's answer
//   that is still not JSON after its one second try (D-496) scores `answer_not_json`, as a run's
//   final text does. Every
//   `discussion_rejected` run records why, as a fixed code (D-494): the rule of the runner's check
//   the record broke, `unusable_view` or `too_many_refused_pull_ins`.
// - **Errors.** A provider error, or any other end of the loop that is not an answer, ends that
//   run as `error` with a fixed reason, and the next run starts. A successful run's final text is
//   scored (`scoreAnswer`).
// - **Context tools.** A case's task lists the context tools its role's bot file declares, as a
//   real run's does (ADR 0119 slice 3c). The cases hold no project records yet (slice 3a's known
//   gap), so the tools run against a stand-in for the state API that has none: each search finds
//   nothing, under the notice "No records yet.", and no item has a history. Calls go through the
//   real client, so the framing, the refusals and the call cap are a real run's.
// - **Documentation lookup.** A case whose task lists documentation hosts (ADR 0119 slice 4b; no
//   bot file declares the lookup yet) gets the real lookup over a stand-in for the proxy's lookup
//   route that is never on the network: every page answers "This page is not available in the
//   weekly model test." So the frame, the URL rules and the limits are a real run's, and no case
//   depends on what a live site says that week.
// - **The chat** (ADR 0141): a case is one turn, asked as the app's service asks it, with its check of
//   the form and its one second try.
// - **The building jobs** (ADR 0141): the Developer's, Platform's and the Designer's cases run on the
//   coding runtime real runs have, in a repository on this machine (./builder.ts), and the checks
//   on what they pushed decide the score.
// - **Browser.** No case has a site to browse (ADR 0119 slice 5c): the case format holds no built
//   site, and a real run gets the browser only when the runner's check of its head gives one. So
//   no case's task has `browser`, QA's frame never names the browser tools here, and the test
//   does not yet measure a QA review with a browser. A known gap (docs/test-plan.md), for a later
//   slice that gives cases a site.
import type { BotFiles } from "../../adapters/contracts-file/bot-files.ts";
import {
  evalRoute,
  type EvalRoute,
} from "../../adapters/contracts-file/eval-routes.ts";
import { evalLimits } from "../../core/model-eval.ts";
import type { RunLimits } from "../../core/runs.ts";
import type { AgentRole } from "../../core/store.ts";
import { isBuildCase, type EvalCase } from "../../eval/cases.ts";
import type { AnswerRun, BuildRun, CaseRun, ChatRun } from "../../eval/inputs.ts";
import {
  scoreAnswer,
  scoreBuild,
  type DiscussionRejection,
  type Score,
} from "../../eval/scoring.ts";
import { DISCUSSION_ERRORS, runDiscussion } from "../claude-api/discussion.ts";
import { qaReviewFrame, structuredFrame } from "../claude-api/image.ts";
import { createWorkspace } from "../claude-api/files.ts";
import { createContextTools, type ContextTools } from "../shared/context-tools.ts";
import { createDocsLookup, type DocsLookup } from "../shared/docs-lookup.ts";
import {
  LOOP_ERRORS,
  runLoop,
  type LoopClock,
  type LoopOptions,
  type MessagesClient,
} from "../claude-api/loop.ts";
import { errorResult, type AgentResult } from "../shared/result.ts";
import {
  runBuild,
  type BuildEnd,
  type BuildOptions,
  type BuildTools,
} from "./builder.ts";
import type { PlanEntry } from "./plan.ts";
import { noPages, noRecords } from "./stand-ins.ts";
import {
  boundFacts,
  boundProviderError,
  roundUsd,
  type EvalReason,
  type EvalRunRecord,
} from "./result.ts";

/**
 * One run per case and model each week (ADR 0117's open point "One run per case"). If one run
 * proves too noisy to compare models week to week, three, as the vision model test uses.
 */
export const RUNS_PER_CASE = 1;

/** One planned run: a case on a plan entry. */
export interface PlannedRun {
  case: EvalCase;
  entry: PlanEntry;
}

/** Every planned run in the job's order: cases in their order, then entries in the plan's. */
export function plannedRuns(
  cases: readonly EvalCase[],
  plan: readonly PlanEntry[],
): PlannedRun[] {
  return cases.flatMap((c) =>
    plan
      .filter((entry) => entry.roles.includes(c.role))
      .flatMap((entry) =>
        Array.from({ length: RUNS_PER_CASE }, () => ({ case: c, entry })),
      ),
  );
}

export interface WeekOptions {
  runId: string;
  planned: readonly PlannedRun[];
  /** Each case's run, built by the runner's builders, by case id. */
  runs: ReadonlyMap<string, CaseRun>;
  bots: BotFiles;
  /** Each provider's address on the job's egress proxy. */
  baseUrls: Readonly<Record<string, string>>;
  capUsd: number;
  spentBeforeUsd: number;
  /** The minutes the week's runs share, from the Job's sizes (D-562). Unset: no time bound. */
  runMinutes?: number;
  /** The loop's settings that are the same for every run (../claude-api/image.ts). */
  loop: Pick<LoopOptions, "maxOutputTokens" | "effort" | "flexCapacityRetries">;
  clock: LoopClock;
  /** The client for one run: the provider's address, and the run's deadline. */
  client: (baseUrl: string, deadline: AbortSignal) => MessagesClient;
  /** The run's deadline after `ms`. */
  deadline: (ms: number) => AbortSignal;
  /** The coding runtime of the building jobs, and the environment it starts in (ADR 0141). */
  buildTools?: BuildTools;
  env?: NodeJS.ProcessEnv;
  /** Tests pass their own. */
  runBuild?: (options: BuildOptions) => Promise<BuildEnd>;
  /** Called after each run, for the job's log. */
  onRecord?: (record: EvalRunRecord) => void;
}

const NO_TOKENS = { uncachedInput: 0, cachedInput: 0, cacheWriteInput: 0, output: 0 };

type TaskRun = Exclude<AnswerRun, ChatRun>;

/** A case's context tools: the real client over the stand-in, which is never on the network. */
export function caseContextTools(run: TaskRun): ContextTools {
  return createContextTools({
    stateApiUrl: "http://eval.invalid/state-api",
    token: "the-weekly-test-has-no-state-api-token",
    allowed: run.task.contextTools ?? [],
    fetchImpl: noRecords,
    log: () => undefined,
  });
}

/**
 * A case's documentation lookup when its task lists hosts: the real client over the stand-in,
 * which is never on the network. None when it lists none.
 */
export function caseDocsLookup(run: TaskRun): DocsLookup | undefined {
  const hosts = run.task.docsLookupHosts ?? [];
  if (hosts.length === 0) return undefined;
  return createDocsLookup({
    lookupUrl: "http://eval.invalid/lookup",
    hosts,
    secrets: [],
    fetchImpl: noPages,
    log: () => undefined,
  });
}

/** The loop's fixed error texts, by reason. */
const LOOP_REASONS: Record<string, EvalReason> = {
  [LOOP_ERRORS.unreachable]: "endpoint_unreachable",
  [LOOP_ERRORS.outputLimit]: "output_limit",
  [LOOP_ERRORS.refused]: "refused",
  [LOOP_ERRORS.unknownStop]: "unknown_stop",
};

/** How a discussion ended early, by its fixed error text, as its rejection (D-494). */
const EARLY_ENDS: Readonly<Record<string, DiscussionRejection>> = {
  [DISCUSSION_ERRORS.badView]: "unusable_view",
  [DISCUSSION_ERRORS.tooManyRefused]: "too_many_refused_pull_ins",
};

/**
 * How a Council discussion that ended without the chair's answer scores, when the model, not the
 * run, ended it: a view call that gave no view, or too many refused pull-ins. Null otherwise.
 */
function discussionEnd(result: AgentResult): Score | null {
  if (result.status !== "error") return null;
  if (result.errorText === DISCUSSION_ERRORS.notJson) {
    return {
      outcome: "unusable",
      code: "answer_not_json",
      detail: "the answer is not JSON",
    };
  }
  const rejection = EARLY_ENDS[result.errorText ?? ""];
  if (rejection === undefined) return null;
  return {
    outcome: "unusable",
    code: "discussion_rejected",
    detail: `the discussion ended early: ${result.errorText}`,
    rejection,
  };
}

/** Why a run that ended without an answer ended. `late`: its deadline has passed. */
function endReason(
  result: AgentResult,
  capLimited: boolean,
  late: boolean,
): EvalReason {
  if (result.providerError) return "provider_error";
  if (result.status === "max_turns") return "max_turns";
  if (result.status === "max_budget") return capLimited ? "cap_limit" : "max_usd";
  // The aborted request ends the loop as an endpoint it could not reach.
  if (late) return "max_minutes";
  return LOOP_REASONS[result.errorText] ?? "run_error";
}

function recordBase({ case: c, entry }: PlannedRun) {
  return {
    caseId: c.id,
    caseVersion: c.version,
    caseSet: c.set,
    role: c.role,
    model: entry.model,
    provider: entry.provider,
    tier: entry.tier,
  };
}

/** A run's limits, as the runner works them out for its job. */
const runLimits = ({ bots }: WeekOptions, c: EvalCase): RunLimits =>
  evalLimits(
    c.role,
    Object.fromEntries(
      Object.values(bots).map((bot) => [bot.role, bot.limits]),
    ) as Record<AgentRole, RunLimits>,
    Object.assign({}, ...Object.values(bots).map((bot) => bot.taskLimits ?? {})),
  );

function skipped(
  planned: PlannedRun,
  reason: "cap_reached" | "time_reached",
): EvalRunRecord {
  return {
    ...recordBase(planned),
    outcome: "skipped",
    reason,
    turns: 0,
    tokens: { ...NO_TOKENS },
    costUsd: 0,
    serviceTierServed: null,
    minutes: 0,
  };
}

type LoopSettings = Omit<LoopOptions, "system" | "tools" | "input"> &
  Required<Pick<LoopOptions, "answerVia">>;

/** One run whose answer is a form or a text, on the loop a real run of its job has. */
async function runAnswer(run: AnswerRun, loop: LoopSettings): Promise<AgentResult> {
  if (run.role === "council") {
    // The Council's case is one discussion on the cast its task carries (ADR 0119 slice 6e).
    return runDiscussion(loop, run.task, []);
  }
  if (run.role === "chat") {
    // As the app's service asks a turn (src/app-server/chat-model.ts).
    const { instructions, records, conversation, turn, form, read } = run.question;
    const { result } = await runLoop({
      ...loop,
      system: instructions,
      tools: [],
      ...(records === undefined ? {} : { context: records }),
      input: conversation,
      turn,
      outputSchema: form,
      checkAnswer: (answer) => {
        const reading = read(answer);
        return "problem" in reading ? reading.problem : null;
      },
    });
    return result;
  }
  const context = caseContextTools(run);
  const lookup = caseDocsLookup(run);
  const { answerVia } = loop;
  const frame =
    run.role === "qa"
      ? qaReviewFrame(
          run.task,
          run.headSha,
          answerVia,
          // The trees are fixed fixtures: their reads are not logged, unlike a real QA run's.
          createWorkspace(run.workspace, () => undefined),
          context,
          lookup,
        )
      : structuredFrame(run.role, run.task, answerVia, context, lookup);
  return (await runLoop({ ...loop, ...frame })).result;
}

async function runOne(
  o: WeekOptions,
  planned: PlannedRun,
  key: string,
  leftUsd: number,
): Promise<EvalRunRecord> {
  const { case: c, entry } = planned;
  const run = o.runs.get(c.id) as CaseRun;
  const limits = runLimits(o, c);
  const route = evalRoute(c.role, entry.provider, o.bots) as EvalRoute;
  const baseUrl = o.baseUrls[route.name] as string;
  const maxUsd = Math.min(limits.maxUsd, leftUsd);
  const deadline = o.deadline(limits.maxMinutes * 60_000);
  const startedAt = o.clock.now();
  let result: AgentResult;
  let score: Score | null = null;
  try {
    if (isBuildCase(c)) {
      const { api } = route;
      if (o.buildTools === undefined || api === undefined)
        throw new Error("the job cannot run a building case");
      const end = await (o.runBuild ?? runBuild)({
        run: run as BuildRun,
        caseDir: c.dir,
        repository: c.input.repo,
        runId: key,
        model: entry.model,
        modelApi: api.kind,
        modelBaseUrl: `${baseUrl}${api.path}`,
        tier: entry.tier,
        price: entry.price,
        limits: { ...limits, maxUsd },
        maxOutputTokens: o.loop.maxOutputTokens,
        tools: o.buildTools,
        env: o.env ?? {},
        signal: deadline,
      });
      result = end.result;
      if (end.outcome !== null) score = scoreBuild(c, end.outcome);
    } else {
      const answer = run as AnswerRun;
      result = await runAnswer(answer, {
        client: o.client(baseUrl, deadline),
        model: entry.model,
        maxTurns: limits.maxTurns,
        maxUsd,
        price: entry.price,
        maxMinutes: limits.maxMinutes,
        serviceTier: entry.tier,
        ...o.loop,
        clock: o.clock,
        answerVia: route.answerVia,
        ...(route.takesCacheKey ? { promptCacheKey: key } : {}),
      });
      if (result.status === "success")
        score = scoreAnswer(c, answer, result.finalText, result.discussion);
      else if (answer.role === "council") score = discussionEnd(result);
    }
  } catch {
    result = errorResult("the run failed");
  }
  const base = recordBase(planned);
  const spent = {
    turns: result.turns ?? 0,
    tokens: { ...NO_TOKENS, ...result.tokens },
    costUsd: result.costUsd ?? 0,
    serviceTierServed: result.serviceTierServed ?? null,
    minutes: Math.round(((o.clock.now() - startedAt) / 60_000) * 100) / 100,
  };
  if (score) {
    return {
      ...base,
      outcome: score.outcome,
      reason: score.code,
      ...spent,
      ...(score.facts ? { facts: boundFacts(score.facts) } : {}),
      ...(score.rejection ? { rejection: score.rejection } : {}),
    };
  }
  const reason = endReason(result, maxUsd < limits.maxUsd, deadline.aborted);
  return {
    ...base,
    outcome: "error",
    reason,
    ...spent,
    ...(reason === "provider_error" && result.providerError
      ? { providerError: boundProviderError(result.providerError) }
      : {}),
  };
}

/** Runs the week's plan; returns one record per planned run, in order. */
export async function runWeek(o: WeekOptions): Promise<EvalRunRecord[]> {
  const records: EvalRunRecord[] = [];
  let spentUsd = o.spentBeforeUsd;
  const startedAt = o.clock.now();
  const fits = (planned: PlannedRun): boolean =>
    o.runMinutes === undefined ||
    (o.clock.now() - startedAt) / 60_000 + runLimits(o, planned.case).maxMinutes <=
      o.runMinutes;
  for (const [i, planned] of o.planned.entries()) {
    const record =
      spentUsd >= o.capUsd
        ? skipped(planned, "cap_reached")
        : !fits(planned)
          ? skipped(planned, "time_reached")
          : await runOne(o, planned, `${o.runId}-${i + 1}`, o.capUsd - spentUsd);
    spentUsd = roundUsd(spentUsd + record.costUsd);
    records.push(record);
    o.onRecord?.(record);
  }
  return records;
}

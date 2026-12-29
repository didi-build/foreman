// How the dispatch flow starts a run (build plan M3.2, ADR 0102, ADR 0106 sections 5 to 7). The
// order is chosen so a failure part way leaves no running agent the store does not know about,
// and no move without a running agent:
//
// 1. Read the item and build the run's input (D-213), with why the item came back on a fix round
//    (O-41). A malformed item refuses here, before anything is written. A Council run's input is
//    its question instead, with the output schema of the question's kind (src/core/council.ts,
//    D-228); a question no longer open refuses here. The Council's call on a visual approval
//    (D-270) has task type `council:visual` and gets the option screenshots as images; one whose
//    screenshots cannot be read refuses here. A QA review's input carries the pull request's
//    change at the head commit: its changed files and diff, read from GitHub (D-431, O-154). A
//    read GitHub refuses or that fails throws here, before anything is written, as Triage's repo
//    map does: the caller keeps it as `start_failed` with GitHub's fixed sentence (D-384), and
//    the next pass tries again. The close-only run of a cancelled item's pull request (D-318,
//    task type `developer:close` or `designer:close`, src/core/pr-close.ts) gets the close input
//    instead: the run's repository, the pull request and the fixed comment; one no longer due
//    refuses here. A Developer, Designer or QA review input, and Triage's, ends with the short
//    summary of the project's records, read from the store for the run's task type (ADR 0119
//    slice 3a, src/core/run-context.ts); the other task types get none. A QA review whose bot
//    file declares the browser (ADR 0119 slice 5c) reads and checks the head's site
//    (`checkQaSite`, src/core/qa-site.ts): with a site, the run gets a browser pod with it; with
//    none, its input says "No browser in this run: <reason>." and the run starts as without the
//    browser (D-479). A read that fails throws here, as the change's does. Without the
//    declaration no site is read.
// 2. Check the dispatch move's guards (`checkStart`), so a run is not started only for its move
//    to be refused, and read the Flex capacity bounds from the settings, so a bad setting
//    refuses before anything is written.
// 3. Mint the state API token and admit the run (`runs.dispatch`): the run, its route and the
//    token's hash commit together.
// 4. Build the task and `start` it with the run's limits (its task type's own for a close run). If
//    either fails, nothing runs: the run ends `fail` and its token is revoked. When the run before
//    it on the item failed to start too, that counts one toward `failure` and asks for the
//    escalation (P-03, src/core/failures.ts, O-44); not for a close run, whose item is Cancelled.
// 5. Record the start (`recordStart`): the handle, the `dispatch_record` and the move, in one
//    transaction. If it refuses (the kill switch, dry run, a guard, or the run was ended by the
//    kill switch's cancel pass meanwhile) or fails, the started run is cancelled through the
//    runtime and ends `cancelled`, token revoked. If that cancel fails too, the handle is kept on
//    the run so the cancel pass can stop it later.
//
// What remains if the store itself is unreachable after `start`: the agent runs with no handle on
// record until its own deadline (activeDeadlineSeconds), its token expires on its own, and the
// stall check reports the run. Nothing the agent does can move the item, since the move was never
// written.
import { finishingStates } from "../../src/core/guards/lock.ts";
import { isOptionFolder } from "../../src/core/option-folders.ts";
import { lockBaseline } from "../../src/core/screen-lock.ts";
import { createBuilderRuns } from "../../src/core/builder-runs.ts";
import { createCouncil } from "../../src/core/council.ts";
import {
  VISUAL_CALL_PREFIX,
  VISUAL_CALL_TASK_TYPE,
} from "../../src/core/visual-call.ts";
import { createFailures } from "../../src/core/failures.ts";
import { createPullRequestCloses } from "../../src/core/pr-close.ts";
import { checkQaSite, type QaSiteCheck } from "../../src/core/qa-site.ts";
import { repoMapBrief, type RepoMap } from "../../src/core/repo-map.ts";
import { contextSection, gatherRunContext } from "../../src/core/run-context.ts";
import { createRunStart } from "../../src/core/run-start.ts";
import { createTriage } from "../../src/core/triage.ts";
import { approvedOptionRecord } from "../../src/core/visual-comparison.ts";
import { hashRunToken } from "../../src/core/run-tokens.ts";
import {
  createRuns,
  limitsFor,
  runCapacityLimits,
  type DispatchRefusal,
  type Runs,
} from "../../src/core/runs.ts";
import type { NoRoute } from "../../src/core/routing.ts";
import type { AgentRole, Json, Run } from "../../src/core/store.ts";
import {
  PUSHING_ROLES,
  qaEvidenceIds,
  runBranch,
  taskInput,
} from "../../src/core/task-input.ts";
import { isCloseTaskType, taskTypeFor } from "../../src/core/task-types.ts";
import type { FlowDeps } from "./compose.ts";
import { dryRunOn } from "./switches.ts";

export interface StartRunInput {
  nodeId: string;
  role: AgentRole;
  headSha?: string | null;
  prNumber?: number | null;
  /** Council: the topic key of the question the run answers. */
  questionTopic?: string | null;
  /**
   * Developer and Designer: their close task type for the close-only run, with the pull request's
   * number (D-318). Left out for every other run.
   */
  taskType?: string | null;
}

export type StartRunResult =
  | { outcome: "planned"; run: Run }
  | { outcome: "not_started"; reason: string; failedGuards: string[] }
  | {
      outcome: "not_admitted";
      reason: DispatchRefusal | "qa_newer_head";
      cancelRunIds?: string[];
      /** With `no_route`: why no candidate passed, for the runner's alert (ADR 0114 section 5). */
      noRoute?: NoRoute;
    }
  | { outcome: "cancelled"; runId: string; reason: string }
  | {
      outcome: "started";
      runId: string;
      handle: unknown;
      transitionId: string | null;
      dispatchRecordId: string | null;
    };

/** Stops a started run and records its end. The end is recorded only once the stop succeeded. */
async function stopStarted(deps: FlowDeps, runs: Runs, runId: string, handle: unknown) {
  try {
    await deps.runtime.cancel(handle);
  } catch (error) {
    // Keep the handle, so the cancel pass can stop the run later. It may already be set.
    await deps.store.setRunHandle(runId, handle as Json).catch(() => false);
    throw error;
  }
  await runs.recordRunnerEnd(runId, "cancelled");
  await deps.runtime.cleanup?.(handle);
}

/** Keeps the map's brief for the app's chat (D-602). Only the chat needs it, so Triage goes on without. */
async function keepSummary(
  deps: FlowDeps,
  projectId: string,
  map: RepoMap,
): Promise<void> {
  const summary = {
    commitSha: map.commitSha,
    text: repoMapBrief(map),
    at: deps.clock.now(),
  };
  await deps.projectSummaries.save(projectId, summary).catch(() => undefined);
}

export async function startRun(
  deps: FlowDeps,
  input: StartRunInput,
): Promise<StartRunResult> {
  const runs = createRuns(deps);
  const { runtime, botVersion } = deps.bots[input.role];
  // A Council run's task type follows its question: the visual call is routed as `council:visual`
  // (D-270), every other question as the Council's default.
  const taskType =
    input.role === "council"
      ? input.questionTopic?.startsWith(VISUAL_CALL_PREFIX)
        ? VISUAL_CALL_TASK_TYPE
        : null
      : input.taskType;
  const request = { ...input, taskType, runtime, botVersion };
  if (await dryRunOn(deps.store)) {
    const plan = await runs.planDispatch(request);
    return plan.admitted
      ? { outcome: "planned", run: plan.run }
      : { outcome: "not_admitted", ...plan };
  }

  const node = await deps.store.getNode(input.nodeId);
  const project = node && (await deps.store.getProject(node.projectId));
  if (!node || !project)
    return { outcome: "not_started", reason: "no_node", failedGuards: [] };
  const branch = PUSHING_ROLES.includes(input.role) ? runBranch(node.id) : null;
  // The close-only run's input names the pull request the store records (D-318).
  const isClose = isCloseTaskType(input.taskType);
  const close = isClose ? await createPullRequestCloses(deps).target(node.id) : null;
  if (close && "why" in close) {
    return { outcome: "not_started", reason: close.why, failedGuards: [] };
  }
  if (
    close &&
    (close.role !== input.role || close.pullRequest.number !== input.prNumber)
  ) {
    return { outcome: "not_started", reason: "close_target_changed", failedGuards: [] };
  }
  // A fix round's input says why the item came back (D-213, O-41).
  const returned =
    branch && !isClose ? await createBuilderRuns(deps).returnReason(node.id) : null;
  const councilTask =
    input.role === "council" && input.questionTopic
      ? await createCouncil(deps).taskFor(input.questionTopic)
      : null;
  if (input.role === "council" && !councilTask) {
    return { outcome: "not_started", reason: "no_open_question", failedGuards: [] };
  }
  if (councilTask && "refused" in councilTask) {
    return { outcome: "not_started", reason: councilTask.refused, failedGuards: [] };
  }
  const council = councilTask;
  // A Triage run's input is the idea's accepted plan and the repo map brief at the default
  // branch's head now; the run records that commit as its headSha, so its answer is checked
  // against the same map (src/core/triage.ts, D-251, D-262).
  const map = input.role === "triage" ? await deps.repoMaps.read(project) : null;
  if (map) await keepSummary(deps, project.id, map);
  const triage = map ? await createTriage(deps).taskFor(node.id, map) : null;
  if (input.role === "triage" && !triage) {
    return { outcome: "not_started", reason: "no_accepted_plan", failedGuards: [] };
  }
  // QA's review never starts without the change it reviews (D-431, ADR 0112's default context).
  const change =
    input.role === "qa" && input.prNumber && input.headSha
      ? await deps.github.readChange(project.repo, input.prNumber, input.headSha)
      : undefined;
  // QA's browser (ADR 0119 slice 5c): the head's site, read only for a bot file that declares it.
  const site: QaSiteCheck | null =
    change && input.headSha && deps.bots.qa.browser === true
      ? await checkQaSite(
          { store: deps.store, sites: deps.qaSites },
          { nodeId: node.id, repo: project.repo, headSha: input.headSha },
        )
      : null;
  // The short summary of the project's records, for the run's task type (ADR 0119 slice 3a,
  // D-459, D-468). Triage gathers its own; the close and Council inputs get none.
  const summary =
    close || council || triage
      ? null
      : await gatherRunContext(deps.store, {
          projectId: project.id,
          node,
          role: input.role,
          taskType: taskTypeFor(deps.taskTypes, input.role, node.track, taskType),
          contracts: deps.contracts,
        });
  // The option Didi approved, once recorded (D-242, D-243 rule 3): named in the Designer's input,
  // and its folder in the task file, so the wrapper removes the other option folders before the
  // pull request (D-515). QA's review names it too, with the fact that the other folders are
  // removed on purpose (D-521). A close run gets neither.
  const record =
    (input.role === "designer" || input.role === "qa") && !close
      ? await approvedOptionRecord(deps.store, node.id)
      : null;
  // A Finishing design run (from the contracts: the states the screen lock's guard holds) and QA's
  // review also get the approved option's locked screens (ADR 0120, D-550).
  const finishing =
    input.role === "designer" && finishingStates(deps.contracts).has(node.state);
  const baseline =
    record && (finishing || input.role === "qa")
      ? await lockBaseline(deps.store, node.id)
      : null;
  const approved =
    record && baseline && baseline !== "invalid"
      ? {
          ...record,
          lockedScreens: baseline.screens.map(({ screen, render }) => ({
            screen,
            render,
          })),
        }
      : record;
  const text = close
    ? close.input
    : council
      ? council.input
      : triage
        ? triage.input
        : taskInput({
            ...input,
            node,
            project,
            branch: branch ?? undefined,
            returned,
            ...(change ? { change } : {}),
            // No site: the run says why, as data, and starts as without the browser (D-479).
            ...(site && !site.browser ? { noBrowser: site.reason } : {}),
            context: summary ? contextSection(summary) : null,
            // The Designer's step comes from the item's state (D-238): the state as the contracts
            // name it and its label, never a database id. It also gets the option Didi approved,
            // once one is recorded (D-242, D-243 rule 3).
            ...(input.role === "designer"
              ? {
                  approvedOption: approved,
                  state: {
                    name: node.state,
                    label: Object.hasOwn(deps.contracts.states, node.state)
                      ? (deps.contracts.states[node.state]?.label ?? node.state)
                      : node.state,
                  },
                }
              : {}),
            // QA's review on a design item past Didi's pick (D-521); none before a pick.
            ...(input.role === "qa" && approved ? { approvedOption: approved } : {}),
          });

  const starts = createRunStart(deps);
  const check = await starts.checkStart(node.id, input.role);
  if (!check.allowed) return { outcome: "not_started", ...check };
  const capacity = await runCapacityLimits(deps.store);

  const stateApiToken = deps.newRunToken();
  const admitted = await runs.dispatch(
    triage ? { ...request, headSha: triage.commitSha } : request,
    {
      tokenHash: hashRunToken(stateApiToken),
    },
  );
  if (!admitted.admitted) return { outcome: "not_admitted", ...admitted };
  const { run } = admitted;

  let handle: unknown;
  try {
    const evidenceIds =
      input.role === "qa" && run.headSha
        ? await qaEvidenceIds(deps.store, node.id, run.headSha)
        : [];
    const task = await deps.tasks.taskFor({
      run,
      node,
      project,
      input: text,
      branch,
      evidenceIds,
      // The Designer's alone, so the wrapper removes the other option folders (D-515). A folder
      // of another shape is left out: the task file's check would refuse the run.
      ...(input.role === "designer" && approved && isOptionFolder(approved.path)
        ? { approvedOptionFolder: approved.path }
        : {}),
      capacity,
      stateApiToken,
      ...(council
        ? { outputSchema: council.outputSchema, discussion: council.discussion }
        : {}),
      ...(council?.images ? { images: council.images } : {}),
      ...(site?.browser ? { site: site.site } : {}),
    });
    handle = await deps.runtime.start(task, limitsFor(deps, input.role, run.taskType));
  } catch (error) {
    // Nothing was started: the run ends `fail`, which also revokes its token. A failed start
    // after another one in a row counts toward `failure` and asks for the escalation (P-03, O-44).
    // A close run's item is Cancelled: nothing is counted, and its end is its outcome (D-318).
    await runs.recordRunnerEnd(run.id, "fail").catch(() => false);
    if (!isClose) {
      await createFailures(deps)
        .dispatchFailed(run.id)
        .catch(() => undefined);
    }
    throw error;
  }

  let recorded;
  try {
    recorded = await starts.recordStart(run, handle as Json);
  } catch (error) {
    await stopStarted(deps, runs, run.id, handle).catch(() => undefined);
    throw error;
  }
  if (!recorded.recorded) {
    await stopStarted(deps, runs, run.id, handle);
    return { outcome: "cancelled", runId: run.id, reason: recorded.reason };
  }
  return {
    outcome: "started",
    runId: run.id,
    handle,
    transitionId: recorded.transitionId,
    dispatchRecordId: recorded.dispatchRecordId,
  };
}

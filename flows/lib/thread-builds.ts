// What the runner does with Didi's taps on "Build it" in the app (ADR 0129): submits each thread's
// plan, opens its approval request, and records the tap as Didi's answer to it, through the same
// code as an approval page. So every guard on the way into Plan accepted holds, and Triage starts as
// after any approval. The build flow (../build-from-chat.ts) and the reconcile pass both call it.
import { createPlanApprovals, newestPlanRequest } from "../../src/core/plans.ts";
import { readSetAsides } from "../../src/core/closures.ts";
import { mustWait } from "../../src/core/plan-waits.ts";
import { isProjectPaused } from "../../src/core/project-pause.ts";
import { submitThread } from "../../src/core/thread-builds.ts";
import { recordAnswer } from "./approval.ts";
import type { FlowDeps } from "./compose.ts";
import { heldBy } from "./switches.ts";

export interface ThreadBuildStep {
  threadId: string;
  /** `accepted`: the plan is accepted, and Triage was started. */
  outcome: "accepted" | "refused" | "not_accepted" | "failed";
  /** Fixed text, never a word of the thread. */
  problem?: string;
}

export interface ThreadBuildsResult {
  heldBy: "kill_switch" | "dry_run" | null;
  builds: ThreadBuildStep[];
}

const APPROVED = { choice: "approve", words: null, approvers: ["didi"] } as const;

async function build(
  deps: FlowDeps,
  thread: Parameters<typeof submitThread>[1],
): Promise<Omit<ThreadBuildStep, "threadId">> {
  const submission = await submitThread(deps, thread);
  if (!submission.submitted) return { outcome: "refused", problem: submission.problem };
  await createPlanApprovals(deps).step(submission.ideaId);
  const idea = await deps.store.getNode(submission.ideaId);
  const request = idea && (await newestPlanRequest(deps.store, idea));
  if (request?.status !== "open")
    return { outcome: "not_accepted", problem: "no open approval request" };
  const answer = await recordAnswer(
    deps,
    request,
    { ...APPROVED, approvers: [...APPROVED.approvers] },
    "app",
  );
  const step = answer.outcome === "recorded" ? answer.plan?.step : undefined;
  return step?.step === "accepted" && step.move.outcome === "applied"
    ? { outcome: "accepted" }
    : { outcome: "not_accepted", problem: "the move into Plan accepted was not made" };
}

/** The plans a Done freed, as part of a flow's result: left out when none started. */
export interface FreedPlans {
  threadBuilds?: ThreadBuildStep[];
}

/**
 * After work that may have reached Done: starts the plans that waited for it (ADR 0135).
 */
export async function startFreedPlans(deps: FlowDeps): Promise<FreedPlans> {
  const { builds } = await takeThreadBuilds(deps);
  return builds.length > 0 ? { threadBuilds: builds } : {};
}

/** Takes every tap that waits. One that fails does not stop the others, and is taken again later. */
export async function takeThreadBuilds(deps: FlowDeps): Promise<ThreadBuildsResult> {
  const held = await heldBy(deps.store);
  if (held !== null) return { heldBy: held, builds: [] };
  const builds: ThreadBuildStep[] = [];
  const setAsides = await readSetAsides(deps.store);
  for (const thread of await deps.threadBuilds.waiting()) {
    // The tap is kept, and lifting the pause or reopening the plan starts this again.
    const projectId = thread.projectId ?? "";
    if (await isProjectPaused(deps.store, projectId)) continue;
    if (setAsides.hasProject(projectId) || setAsides.hasWork(thread.id)) continue;
    try {
      // The tap is kept until the work the plan names is done (ADR 0135).
      if (await mustWait(deps.store, thread)) continue;
      builds.push({ threadId: thread.id, ...(await build(deps, thread)) });
    } catch {
      builds.push({ threadId: thread.id, outcome: "failed" });
    }
  }
  return { heldBy: null, builds };
}

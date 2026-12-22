// "Build it" in the app (ADR 0129): Didi's tap on a thread's plan becomes the submission that a plan
// from `POST /plans` is too, so everything after it is the same (./plans.ts). Pure over its ports.
import type { ChatRecord } from "./app-chats.ts";
import { chatPlanHash, type ChatEvent } from "./chat.ts";
import {
  createPlanSubmissions,
  PLAN_LIMITS,
  readPlanSubmission,
  type PlanAnswer,
  type PlanSubmissionOptions,
} from "./plans.ts";

/** The taps the runner has not finished with: no idea yet, or one that still waits for its plan. */
export interface ThreadBuilds {
  /** Each thread as it stands, the oldest tap first. */
  waiting(): Promise<ChatRecord[]>;
}

const NEEDS_DIDI = {
  needed: "yes",
  reason: "Didi planned this in the app and tapped Build it.",
};

/** What Didi said in the thread, each with what it answers. The newest ones, when there are many. */
export function threadAnswers(events: readonly ChatEvent[]): PlanAnswer[] {
  const { answers, questionChars, answerChars } = PLAN_LIMITS;
  let question = "What is the idea?";
  const said: PlanAnswer[] = [];
  for (const event of events) {
    if (event.kind === "persona" && event.text !== "")
      question = event.text.slice(0, questionChars);
    if (event.kind === "didi")
      said.push({ question, answer: event.text.slice(0, answerChars) });
  }
  return said.slice(-answers);
}

export type ThreadSubmission =
  { submitted: true; ideaId: string } | { submitted: false; problem: string };

/** Records the thread's plan on its idea, once. */
export async function submitThread(
  options: PlanSubmissionOptions,
  thread: ChatRecord,
): Promise<ThreadSubmission> {
  const { store } = options;
  const { id, projectId, plan, build, events } = thread;
  const refused = (problem: string): ThreadSubmission => ({
    submitted: false,
    problem,
  });
  const project = projectId === null ? null : await store.getProject(projectId);
  if (!project || build === null || plan.draft === null)
    return refused("the thread has no plan to build");
  // The service checked this at the tap. The runner acts on it, so it checks for itself.
  if (chatPlanHash(plan) !== build.hash)
    return refused("the plan is not the one Didi approved");
  if (await store.getNode(id)) return { submitted: true, ideaId: id };

  const { title, plan: text, productDirection } = plan.draft;
  const read = readPlanSubmission({
    projectSlug: project.slug,
    title,
    plan: text,
    productDirection,
    answers: threadAnswers(events),
    needsDidi: NEEDS_DIDI,
  });
  if ("problem" in read) return refused(read.problem);
  const recorded = await createPlanSubmissions(options).submit(read.submission, {
    threadId: id,
    planHash: build.hash,
  });
  return recorded.recorded
    ? { submitted: true, ideaId: recorded.ideaId }
    : refused(recorded.reason);
}

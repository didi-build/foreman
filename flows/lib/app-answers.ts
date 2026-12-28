// What the runner does with Didi's answers from the app (ADR 0131): checks each against its request
// again, then records it and takes what follows, through the same code as an approval page and the
// Answer a request form. The app's flow (../build-from-chat.ts) and the reconcile pass both call it.
import { appAnswerProblem, type AppAnswer } from "../../src/core/app-answers.ts";
import { recordAnswer } from "./approval.ts";
import type { FlowDeps } from "./compose.ts";

export interface AppAnswerStep {
  gateRequestId: string;
  outcome: "recorded" | "already_closed" | "refused" | "failed";
  /** Fixed text, never Didi's words. */
  problem?: string;
}

async function take(
  deps: FlowDeps,
  answer: AppAnswer,
): Promise<Omit<AppAnswerStep, "gateRequestId">> {
  const gate = await deps.store.getGateRequest(answer.requestId);
  if (gate?.status !== "open") return { outcome: "already_closed" };
  // The service checked this at the tap. The runner acts on it, so it checks for itself.
  if (gate.owner !== "didi") return { outcome: "refused", problem: "not Didi's" };
  const problem = appAnswerProblem(gate, answer);
  if (problem !== null) return { outcome: "refused", problem };
  const { choice, options, words } = answer;
  const { outcome } = await recordAnswer(
    deps,
    gate,
    { choice, options, words, approvers: ["didi"] },
    "app",
  );
  return { outcome };
}

/**
 * Takes every answer that waits. An answer is recorded also while Foreman is paused, as from
 * Windmill (D-201), and what follows it waits. One that fails does not stop the others.
 */
export async function takeAppAnswers(deps: FlowDeps): Promise<AppAnswerStep[]> {
  const steps: AppAnswerStep[] = [];
  for (const answer of await deps.appAnswers.waiting()) {
    const gateRequestId = answer.requestId;
    try {
      steps.push({ gateRequestId, ...(await take(deps, answer)) });
    } catch {
      steps.push({ gateRequestId, outcome: "failed" });
    }
  }
  return steps;
}

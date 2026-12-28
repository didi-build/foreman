// What the runner does with Didi's answers from the app (ADR 0131): checks each against its request
// again, then records it and takes what follows, through the same code as an approval page and the
// Answer a request form. `stop` is no answer to the request: it cancels the work (ADR 0133). The app's flow (../build-from-chat.ts) and the reconcile pass both call it.
import { appAnswerProblem, type AppAnswer } from "../../src/core/app-answers.ts";
import type { GateRequest } from "../../src/core/store.ts";
import { stopWork } from "../../src/core/stop-work.ts";
import { recordAnswer } from "./approval.ts";
import { closePass } from "./close-runs.ts";
import type { FlowDeps } from "./compose.ts";

export interface AppAnswerStep {
  gateRequestId: string;
  /** `waits`: nothing was done yet, and the next flow or reconcile pass takes it again. */
  outcome: "recorded" | "already_closed" | "refused" | "failed" | "stopped" | "waits";
  /** Fixed text, never Didi's words. */
  problem?: string;
}

/**
 * Stops the work the request is about, as Didi's cancel form does, and closes the pull requests of
 * what it cancelled. An item with a run in progress is cancelled when the run ends, so the request
 * is closed here: Didi has decided it.
 */
async function stop(
  deps: FlowDeps,
  gate: GateRequest,
  words: string,
): Promise<Omit<AppAnswerStep, "gateRequestId">> {
  if (gate.nodeId === null) return { outcome: "refused", problem: "no work to stop" };
  const stopped = await stopWork(deps, gate.nodeId, words);
  if (stopped.step === "waits") return { outcome: "waits", problem: stopped.for };
  await deps.store.transaction((tx) =>
    tx.closeGateRequest(gate.id, { status: "cancelled", at: deps.clock.now() }),
  );
  await closePass(
    deps,
    stopped.cancels.map(({ nodeId }) => nodeId),
  );
  return { outcome: "stopped" };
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
  if (choice === "stop") return stop(deps, gate, words);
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

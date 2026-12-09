// Guards on the design track: options and Didi's visual approval (ADR 0105). The spec guards
// went with Writing spec and Building components (ADR 0120, D-550); the screen lock's guard is in
// ./lock.ts and the option folder check in ./options.ts. Topic keys follow one convention: the
// visual-approval request for a node is `visual-approval:<node id>`.
import type { GuardCheck, GuardContext } from "../contracts.ts";
import type { CurrentDecision, Json } from "../store.ts";
import { latest, result } from "./evidence.ts";

export const visualApprovalTopic = (nodeId: string): string =>
  `visual-approval:${nodeId}`;

const scopeOf = (decision: CurrentDecision): { [key: string]: Json } =>
  typeof decision.scope === "object" &&
  decision.scope !== null &&
  !Array.isArray(decision.scope)
    ? decision.scope
    : {};

/**
 * The latest active decision on the node's visual-approval request since the node entered its
 * current state, if any. An answer from before, for options a Council redo threw away (D-231), is
 * not an answer to the options waiting now. The two answer guards below and the item's move on
 * the answer (../visual-answers.ts, D-501) read it here, so they read the same answer.
 */
export async function latestVisualAnswer(
  store: Pick<GuardContext["store"], "listDecisionsForNode">,
  node: Pick<GuardContext["node"], "id" | "stateSince">,
): Promise<CurrentDecision | undefined> {
  const topic = visualApprovalTopic(node.id);
  return latest(
    (await store.listDecisionsForNode(node.id)).filter(
      (d) =>
        d.status === "active" &&
        scopeOf(d).topicKey === topic &&
        d.recordedAt.getTime() >= node.stateSince.getTime(),
    ),
  );
}

const visualAnswer = (ctx: GuardContext): Promise<CurrentDecision | undefined> =>
  latestVisualAnswer(ctx.store, ctx.node);

/**
 * The Designer's options are attached (screenshots) and one visual-approval request is open. Both
 * are written by the runner's option capture (../option-capture.ts, O-88), never by an agent.
 */
export async function optionsAttached(ctx: GuardContext): Promise<GuardCheck> {
  const shots = await ctx.store.listEvidence({
    nodeId: ctx.node.id,
    kind: "screenshot",
  });
  if (shots.length === 0)
    return result("options_attached", false, [], "no options attached");
  const ids = shots.map((s) => s.id);
  const request = await ctx.store.findOpenGateRequest(
    ctx.node.projectId,
    visualApprovalTopic(ctx.node.id),
  );
  if (request?.kind !== "visual_approval") {
    return result("options_attached", false, ids, "no open visual-approval request");
  }
  return result(
    "options_attached",
    true,
    ids,
    `${shots.length} option(s), request open`,
  );
}

/**
 * Didi's latest answer on the visual-approval request is an approval, verbatim. The approval page
 * makes feedback optional for Approve and requires one option instead (D-254), so an approval
 * with no words passes when it names the approved option (`scope.option`).
 */
export async function approvalRecorded(ctx: GuardContext): Promise<GuardCheck> {
  const answer = await visualAnswer(ctx);
  if (!answer) return result("approval_recorded", false, [], "no answer recorded");
  if (answer.kind !== "approval" || answer.byActor !== "didi") {
    return result(
      "approval_recorded",
      false,
      [],
      "the latest answer is not Didi's approval",
    );
  }
  const option = scopeOf(answer).option;
  if (answer.textVerbatim.trim() === "" && typeof option !== "string") {
    return result(
      "approval_recorded",
      false,
      [],
      "the approval has no verbatim text and names no option",
    );
  }
  return result(
    "approval_recorded",
    true,
    [],
    `approved by Didi (decision ${answer.id})`,
  );
}

/** Didi's latest answer asks for changes or rejects, verbatim. */
export async function changesRequestedRecorded(ctx: GuardContext): Promise<GuardCheck> {
  const name = "changes_requested_recorded";
  const answer = await visualAnswer(ctx);
  if (!answer) return result(name, false, [], "no answer recorded");
  const outcome = scopeOf(answer).outcome;
  if (
    answer.byActor !== "didi" ||
    answer.kind !== "answer" ||
    (outcome !== "changes_requested" && outcome !== "rejected")
  ) {
    return result(name, false, [], "the latest answer does not ask for changes");
  }
  if (answer.textVerbatim.trim() === "")
    return result(name, false, [], "the answer has no verbatim text");
  return result(
    name,
    true,
    [],
    `Didi ${outcome === "rejected" ? "rejected" : "asked for changes"}`,
  );
}

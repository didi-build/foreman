// Seam: Didi's answers from the app on the runner's side (flow, ADR 0131), with fake adapters on the
// memory store and both machines' real contracts and guards. The rules of an answer and what follows
// one are the approval page's own code, tested in transition-flows.test.ts and
// answer-request-flows.test.ts. Synthetic data only.
import { describe, expect, it } from "vitest";

import { run as fromAppFlow } from "../../flows/build-from-chat.ts";
import { run as reconcileFlow } from "../../flows/reconcile.ts";
import type { AppAnswer } from "../../src/core/app-answers.ts";
import { ANSWER_PROBLEMS } from "../../src/core/approvals.ts";
import { visualApprovalTopic } from "../../src/core/guards/design.ts";
import type { GateRequest } from "../../src/core/store.ts";
import { createFlowFixture } from "./flow-fixture.ts";

/** A design item that waits for Didi's pick, and Didi's answer to it from the app. */
async function answered(
  over: Partial<AppAnswer> = {},
  gateOver: Partial<Pick<GateRequest, "kind" | "owner">> = {},
) {
  const f = await createFlowFixture();
  await f.live();
  const node = await f.node("waiting_for_didi", {
    track: "design",
    ownerRole: "operator",
  });
  const gate = await f.openGate(node.id, visualApprovalTopic(node.id), {
    kind: "visual_approval",
    owner: "didi",
    payload: { options: ["cards", "rows"] },
    ...gateOver,
  });
  f.appAnswers.push({
    requestId: gate.id,
    choice: "approve",
    options: ["rows"],
    words: "  Rows, as they are.  ",
    ...over,
  });
  const decisions = () => f.store.listDecisionsForNode(node.id);
  return { f, node, gate, decisions };
}

describe("an answer from the app", () => {
  it("is Didi's decision, word for word, and the item moves on", async () => {
    const { f, node, gate, decisions } = await answered();
    expect((await fromAppFlow(f.deps)).answers).toEqual([
      { gateRequestId: gate.id, outcome: "recorded" },
    ]);
    expect(await decisions()).toMatchObject([
      {
        kind: "approval",
        byActor: "didi",
        textVerbatim: "  Rows, as they are.  ",
        scope: { via: "app", outcome: "approved", option: "rows" },
      },
    ]);
    expect((await f.store.getNode(node.id))?.state).toBe("finishing_design");
  });

  it("is taken once, whichever flow comes next", async () => {
    const { f, decisions } = await answered();
    await fromAppFlow(f.deps);
    expect((await fromAppFlow(f.deps)).answers).toEqual([]);
    expect((await reconcileFlow(f.deps)).appAnswers).toEqual([]);
    expect(await decisions()).toHaveLength(1);
  });

  it("is taken by the reconcile pass when no flow was started", async () => {
    const { f, gate } = await answered();
    expect((await reconcileFlow(f.deps)).appAnswers).toEqual([
      { gateRequestId: gate.id, outcome: "recorded" },
    ]);
  });

  it("is recorded while Foreman is paused, and nothing moves", async () => {
    const { f, node, decisions } = await answered();
    await f.setting("kill_switch", true);
    expect((await fromAppFlow(f.deps)).answers).toMatchObject([
      { outcome: "recorded" },
    ]);
    expect(await decisions()).toHaveLength(1);
    expect((await f.store.getNode(node.id))?.state).toBe("waiting_for_didi");
  });

  it.each([
    [
      "an answer that breaks a rule",
      { options: [] },
      {},
      ANSWER_PROBLEMS.approveNeedsOneOption,
    ],
    [
      "a kind that stays on Windmill",
      {},
      { kind: "spend" as const },
      "This request is answered in Windmill.",
    ],
    ["a request that is not Didi's", {}, { owner: "council" as const }, "not Didi's"],
  ])("refuses %s and records nothing", async (_what, over, gateOver, problem) => {
    const { f, gate, decisions } = await answered(over, gateOver);
    expect((await fromAppFlow(f.deps)).answers).toEqual([
      { gateRequestId: gate.id, outcome: "refused", problem },
    ]);
    expect(await decisions()).toEqual([]);
    expect((await f.store.getGateRequest(gate.id))?.status).toBe("open");
  });

  it("does not stop the others when one fails", async () => {
    const { f, gate } = await answered();
    f.deps.appAnswers.waiting = async () => [
      { ...f.appAnswers[0]!, requestId: "broken" },
      f.appAnswers[0]!,
    ];
    const { getGateRequest } = f.store;
    f.store.getGateRequest = (id) =>
      id === "broken"
        ? Promise.reject(new Error("not a uuid"))
        : getGateRequest.call(f.store, id);
    expect((await fromAppFlow(f.deps)).answers).toEqual([
      { gateRequestId: "broken", outcome: "failed" },
      { gateRequestId: gate.id, outcome: "recorded" },
    ]);
  });
});

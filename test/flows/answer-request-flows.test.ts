// Seam: Didi's Answer a request form (D-501) and the reconcile flow's visual answer pass, with fake
// adapters on the memory store and the real machine-2 contracts and guards. The form records with
// the approval resume step's own code, so the page's rules (D-254) are tested once, in
// test/flows/transition-flows.test.ts; this covers what the form does differently (only Didi's
// open requests, a broken rule leaves the request open, the answer says it came from the form) and
// the design item's move on Didi's visual answer, from the form and from the pass.
import { describe, expect, it } from "vitest";

import { run as answerRequest } from "../../flows/answer-request.ts";
import { run as dispatch } from "../../flows/dispatch.ts";
import {
  MAX_REQUEST_CHOICES,
  openRequestChoices,
  requestOptionChoices,
  type AnswerRequestFields,
} from "../../flows/lib/answer-request.ts";
import { visualAnswerPass } from "../../flows/lib/live-passes.ts";
import { ANSWER_PROBLEMS } from "../../src/core/approvals.ts";
import { visualApprovalTopic } from "../../src/core/guards/design.ts";
import { optionScreenshotPayload } from "../../src/core/visual-comparison.ts";
import { createVisualAnswers } from "../../src/core/visual-answers.ts";
import { createFlowFixture } from "./flow-fixture.ts";

/** A design item waiting for Didi, its visual-approval request open with options a, b and c. */
async function waiting() {
  const f = await createFlowFixture();
  await f.live();
  const node = await f.node("waiting_for_didi", {
    track: "design",
    ownerRole: "operator",
  });
  const gate = await f.openGate(node.id, visualApprovalTopic(node.id), {
    kind: "visual_approval",
    owner: "didi",
    payload: { options: ["a", "b", "c"] },
  });
  const form = (fields: Partial<AnswerRequestFields>): AnswerRequestFields => ({
    gateRequestId: gate.id,
    decision: "Approve",
    options: [],
    feedback: "",
    smallTweak: "",
    ...fields,
  });
  return { f, node, gate, form };
}

describe("the Answer a request form (flow: fake adapters, D-501)", () => {
  it("records Approve as Didi's approval from the form, with no page link, moves the item into Finishing design and starts the Designer's finishing run (D-502, D-550)", async () => {
    const { f, node, gate, form } = await waiting();
    // Option capture's screenshot of option b, which the Designer's input names (D-243 rule 3).
    const path = "design/gallery/how-it-works/options/b";
    await f.evidence(
      node.id,
      "screenshot",
      optionScreenshotPayload({
        option: "b",
        path,
        file: "options/b.png",
        sha256: "e".repeat(64),
        width: 300,
        height: 200,
        regions: [],
      }),
      { commitSha: "c".repeat(40) },
    );
    const result = await answerRequest(
      f.deps,
      form({
        options: ["b"],
        feedback: "  B, as is.  ",
        smallTweak: "Yes, a small tweak",
      }),
    );
    expect(result).toMatchObject({
      outcome: "recorded",
      heldBy: null,
      visual: {
        step: { step: "approved", move: { outcome: "applied" } },
        builderRuns: [{ nodeId: node.id, role: "designer", cause: "next_step" }],
      },
    });
    const input = f.tasksFor.at(-1)?.input ?? "";
    expect(input).toContain(
      "## The item's state\n\nfinishing_design (Finishing design).",
    );
    expect(input).toContain(`Didi approved option b, from ${path}, as committed at`);
    expect(input).not.toContain("Why the item came back");
    // The wrapper removes the other option folders beside it before the pull request (D-515).
    // A Finishing design run moves the approved folder, so it gets no commit to put it back from
    // (D-523, D-548 point 4), and no spec step: there is none any more (D-535, D-550).
    expect(f.tasksFor.at(-1)?.approvedOptionFolder).toBe(path);
    expect(f.tasksFor.at(-1)).not.toHaveProperty("approvedOptionCommit");
    expect(f.tasksFor.at(-1)).not.toHaveProperty("specStep");
    const [decision] = await f.store.listDecisionsForNode(node.id);
    expect(decision).toMatchObject({
      kind: "approval",
      byActor: "didi",
      textVerbatim: "  B, as is.  ",
      scope: {
        topicKey: visualApprovalTopic(node.id),
        gateRequestId: gate.id,
        outcome: "approved",
        option: "b",
        via: "answer_form",
        approvers: [],
        smallTweak: true,
      },
    });
    expect(decision?.scope).not.toHaveProperty("pageUrl");
    expect(await f.store.getGateRequest(gate.id)).toMatchObject({ status: "answered" });
    expect((await f.store.getNode(node.id))?.state).toBe("finishing_design");
  });

  it("still sends the approval's commit to a Designer run outside Finishing design, so the wrapper puts the folder back there (D-523, D-548 point 4)", async () => {
    const f = await createFlowFixture();
    await f.live();
    // An item back in exploration with Didi's earlier pick still on record.
    const node = await f.node("in_design_exploration", {
      track: "design",
      ownerRole: "designer",
    });
    const path = "design/gallery/how-it-works/options/b";
    await f.evidence(
      node.id,
      "screenshot",
      optionScreenshotPayload({
        option: "b",
        path,
        file: "options/b.png",
        sha256: "e".repeat(64),
        width: 300,
        height: 200,
        regions: [],
      }),
      { commitSha: "c".repeat(40) },
    );
    await f.store.insertDecision({
      id: f.deps.ids.next(),
      projectId: f.projectId,
      nodeId: node.id,
      kind: "approval",
      scope: {
        topicKey: visualApprovalTopic(node.id),
        outcome: "approved",
        option: "b",
      },
      textVerbatim: "",
      byActor: "didi",
      recordedAt: f.clock.now(),
    });
    expect(await dispatch(f.deps, { nodeId: node.id, role: "designer" })).toMatchObject(
      {
        outcome: "started",
      },
    );
    expect(f.tasksFor.at(-1)).toMatchObject({
      approvedOptionFolder: path,
      approvedOptionCommit: "c".repeat(40),
    });
  });

  it("records Request changes with Didi's words, sends the item back to exploration and starts the Designer's fix round", async () => {
    const { f, node, form } = await waiting();
    const result = await answerRequest(
      f.deps,
      form({
        decision: "Request changes",
        options: ["a", "c"],
        feedback: "The header of a with the cards of c.",
      }),
    );
    expect(result).toMatchObject({
      outcome: "recorded",
      visual: {
        step: { step: "returned", move: { outcome: "applied" } },
        builderRuns: [{ nodeId: node.id, role: "designer", cause: "returned" }],
      },
    });
    expect(await f.store.listDecisionsForNode(node.id)).toMatchObject([
      {
        kind: "answer",
        textVerbatim: "The header of a with the cards of c.",
        scope: {
          outcome: "changes_requested",
          options: ["a", "c"],
          via: "answer_form",
        },
      },
    ]);
    expect((await f.store.getNode(node.id))?.state).toBe("in_design_exploration");
    // Back to exploring: no spec step (D-535).
    expect(f.tasksFor.at(-1)).not.toHaveProperty("specStep");
  });

  it("drops blank option rows and the spaces around a name", async () => {
    const { f, node, form } = await waiting();
    await answerRequest(f.deps, form({ options: ["", " b ", "  "] }));
    expect(await f.store.listDecisionsForNode(node.id)).toMatchObject([
      { kind: "approval", scope: { option: "b" } },
    ]);
  });

  it.each([
    [{ options: [] }, ANSWER_PROBLEMS.approveNeedsOneOption],
    [{ options: ["z"] }, ANSWER_PROBLEMS.unknownOption],
    [{ decision: "Reject", feedback: "  " }, ANSWER_PROBLEMS.rejectNeedsFeedback],
  ])(
    "an answer that breaks a rule records nothing and leaves the same request open, naming its options (%j)",
    async (fields, problem) => {
      const { f, node, gate, form } = await waiting();
      const before = await f.footprint(node.id);
      expect(await answerRequest(f.deps, form(fields))).toEqual({
        outcome: "not_recorded",
        problem,
        options: ["a", "b", "c"],
      });
      expect(await f.footprint(node.id)).toBe(before);
      expect(await f.store.getGateRequest(gate.id)).toMatchObject({ status: "open" });
    },
  );

  it("answers only Didi's own requests, and writes nothing for any other", async () => {
    const { f, node, form } = await waiting();
    const councils = await f.openGate(node.id, `council-question:${node.id}`, {
      kind: "council_question",
      owner: "council",
    });
    const before = await f.footprint(node.id);
    expect(
      await answerRequest(f.deps, form({ gateRequestId: councils.id, options: ["b"] })),
    ).toEqual({ outcome: "not_didis_request" });
    expect(await f.footprint(node.id)).toBe(before);
  });

  it.each([["not-a-request-id"], ["60000000-0000-4000-8000-000000000999"]])(
    "finds no request for %s, and writes nothing",
    async (gateRequestId) => {
      const { f, node, form } = await waiting();
      const before = await f.footprint(node.id);
      expect(await answerRequest(f.deps, form({ gateRequestId }))).toEqual({
        outcome: "no_gate_request",
      });
      expect(await f.footprint(node.id)).toBe(before);
    },
  );

  it("takes the id with the spaces a copy can bring, and records one answer only", async () => {
    const { f, node, gate, form } = await waiting();
    expect(
      await answerRequest(
        f.deps,
        form({ gateRequestId: ` ${gate.id}\n`, options: ["a"] }),
      ),
    ).toMatchObject({ outcome: "recorded" });
    expect(await answerRequest(f.deps, form({ options: ["c"] }))).toEqual({
      outcome: "already_closed",
    });
    expect(await f.store.listDecisionsForNode(node.id)).toHaveLength(1);
  });
});

describe("the visual answer pass (flow: fake adapters, D-501)", () => {
  it("takes the move on an answer recorded under dry run once dry run is off, once", async () => {
    const { f, node, form } = await waiting();
    await f.setting("dry_run", true);
    expect(await answerRequest(f.deps, form({ options: ["b"] }))).toMatchObject({
      outcome: "recorded",
      heldBy: "dry_run",
      visual: { step: { step: "dry_run" } },
    });
    expect((await f.store.getNode(node.id))?.state).toBe("waiting_for_didi");
    expect(await f.transitions(node.id)).toEqual([]);

    await f.live();
    expect(await visualAnswerPass(f.deps)).toMatchObject([
      { nodeId: node.id, step: "approved", move: { outcome: "applied" } },
    ]);
    expect((await f.store.getNode(node.id))?.state).toBe("finishing_design");
    // In Finishing design the item has no move on a visual answer, so the next pass passes it by.
    expect(await visualAnswerPass(f.deps)).toEqual([]);
    expect(await f.transitions(node.id)).toHaveLength(1);
  });

  it("waits while Didi has not answered, and asks nothing under the kill switch", async () => {
    const { f, node, form } = await waiting();
    expect(await visualAnswerPass(f.deps)).toEqual([
      { nodeId: node.id, step: "waiting" },
    ]);
    await f.killed();
    // The answer is still recorded under the switch (D-201); the move waits.
    expect(await answerRequest(f.deps, form({ options: ["a"] }))).toMatchObject({
      outcome: "recorded",
      heldBy: "kill_switch",
      visual: { step: { step: "kill_switch" } },
    });
    expect(await createVisualAnswers(f.deps).step(node.id)).toEqual({
      nodeId: node.id,
      step: "kill_switch",
    });
    expect((await f.store.getNode(node.id))?.state).toBe("waiting_for_didi");
  });

  it("reads no answer from before the item entered its state", async () => {
    const f = await createFlowFixture();
    await f.live();
    // The item came back after a Council redo (D-231): an older answer is not for these options.
    const node = await f.node("waiting_for_didi", {
      track: "design",
      ownerRole: "operator",
      stateSince: new Date(f.clock.now().getTime() + 60_000),
    });
    const gate = await f.openGate(node.id, visualApprovalTopic(node.id), {
      kind: "visual_approval",
      owner: "didi",
      payload: { options: ["a", "b"] },
    });
    expect(
      await answerRequest(f.deps, {
        gateRequestId: gate.id,
        decision: "Approve",
        options: ["a"],
        feedback: "",
        smallTweak: "",
      }),
    ).toMatchObject({ outcome: "recorded", visual: { step: { step: "waiting" } } });
    expect((await f.store.getNode(node.id))?.state).toBe("waiting_for_didi");
  });

  it("passes by an item in a state with no move on a visual answer", async () => {
    const f = await createFlowFixture();
    await f.live();
    const node = await f.node("finishing_design", { track: "design" });
    expect(await createVisualAnswers(f.deps).step(node.id)).toEqual({
      nodeId: node.id,
      step: "not_waiting",
    });
  });
});

describe("the form's list of Didi's open requests (flow: fake adapters, D-511)", () => {
  it("lists only Didi's open requests, blocking first then the oldest, each by its project, kind, item and wait", async () => {
    const f = await createFlowFixture();
    const project = (await f.store.listProjects())[0];
    const older = await f.node("in_development", { title: "Fix the footer" });
    const design = await f.node("waiting_for_didi", {
      track: "design",
      ownerRole: "operator",
      title: "Design the Questions section",
    });
    const escalation = await f.openGate(older.id, "escalation:1", {
      kind: "escalation",
      owner: "didi",
      blocking: false,
    });
    await f.openGate(older.id, "council:1", { owner: "council" });
    const closed = await f.openGate(older.id, "escalation:2", {
      kind: "escalation",
      owner: "didi",
    });
    await f.store.closeGateRequest(closed.id, {
      status: "cancelled",
      at: f.clock.now(),
    });
    f.advanceMinutes(150);
    const visual = await f.openGate(design.id, visualApprovalTopic(design.id), {
      kind: "visual_approval",
      owner: "didi",
      payload: { options: ["a", "b"] },
    });
    f.advanceMinutes(16);

    const choices = await openRequestChoices(f.deps);
    expect(choices).toEqual([
      {
        value: visual.id,
        label: `${project?.name}: visual approval on "Design the Questions section", waiting 16 min`,
      },
      {
        value: escalation.id,
        label: `${project?.name}: escalation on "Fix the footer", waiting 2 h`,
      },
    ]);
    // The chosen row's value is the request's id, as the form's answer reads it.
    expect(
      await answerRequest(f.deps, {
        gateRequestId: choices[0]?.value ?? "",
        decision: "Approve",
        options: ["b"],
        feedback: "",
        smallTweak: "",
      }),
    ).toMatchObject({ outcome: "recorded" });
    expect((await openRequestChoices(f.deps)).map((c) => c.value)).toEqual([
      escalation.id,
    ]);
  });

  it("shows at most the bound's number of rows", async () => {
    const f = await createFlowFixture();
    const node = await f.node("in_development");
    for (let i = 0; i <= MAX_REQUEST_CHOICES; i++) {
      await f.openGate(node.id, `escalation:${i}`, {
        kind: "escalation",
        owner: "didi",
      });
    }
    expect(await openRequestChoices(f.deps)).toHaveLength(MAX_REQUEST_CHOICES);
  });
});

describe("the form's list of the chosen request's options (flow: fake adapters, D-534)", () => {
  it("lists the chosen request's own option names, each row named and valued by the name the answer takes", async () => {
    const { f, gate, form } = await waiting();
    const choices = await requestOptionChoices(f.deps, gate.id);
    expect(choices).toEqual([
      { value: "a", label: "a" },
      { value: "b", label: "b" },
      { value: "c", label: "c" },
    ]);
    // The picked rows' values are what the form sends, and the answer records them as before.
    expect(
      await answerRequest(f.deps, form({ options: [choices[1]?.value ?? ""] })),
    ).toMatchObject({ outcome: "recorded" });
  });

  it("takes the id with the spaces a copy can bring", async () => {
    const { f, gate } = await waiting();
    expect(await requestOptionChoices(f.deps, ` ${gate.id}\n`)).toHaveLength(3);
  });

  it.each([
    ["no request chosen yet", undefined],
    ["an empty field", ""],
    ["text that is not an id", "not-a-request-id"],
    ["an id that is no request", "60000000-0000-4000-8000-000000000999"],
  ])("lists nothing for %s", async (_case, gateRequestId) => {
    const { f } = await waiting();
    expect(await requestOptionChoices(f.deps, gateRequestId)).toEqual([]);
  });

  it("lists nothing for a request that is not Didi's, no longer open, or lists no options", async () => {
    const { f, node, gate, form } = await waiting();
    const councils = await f.openGate(node.id, `council-question:${node.id}`, {
      kind: "council_question",
      owner: "council",
      payload: { options: ["a", "b"] },
    });
    expect(await requestOptionChoices(f.deps, councils.id)).toEqual([]);
    const escalation = await f.openGate(node.id, `escalation:${node.id}`, {
      kind: "escalation",
      owner: "didi",
    });
    expect(await requestOptionChoices(f.deps, escalation.id)).toEqual([]);
    expect(await answerRequest(f.deps, form({ options: ["a"] }))).toMatchObject({
      outcome: "recorded",
    });
    expect(await requestOptionChoices(f.deps, gate.id)).toEqual([]);
  });

  it("writes nothing", async () => {
    const { f, node, gate } = await waiting();
    const before = await f.footprint(node.id);
    await requestOptionChoices(f.deps, gate.id);
    expect(await f.footprint(node.id)).toBe(before);
  });
});

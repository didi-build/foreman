import { describe, expect, it } from "vitest";

import { visualApprovalTopic } from "./design.ts";
import { NODE, fixture } from "./testing.ts";

const topic = visualApprovalTopic(NODE);

describe("design guards (unit: guards on the memory store, ADR 0105)", () => {
  it("no longer has the spec guards, which went with Writing spec and Building components (ADR 0120, D-550)", async () => {
    const f = await fixture({ track: "design" });
    for (const name of [
      "spec_edited_by_designer_only",
      "scope_matches_plan",
      "spec_components_exist",
    ]) {
      await expect(f.check(name), name).rejects.toThrow(`no guard ${name}`);
    }
  });

  describe("options_attached", () => {
    it("passes with options attached and an open visual-approval request", async () => {
      const f = await fixture({ track: "design" });
      await f.evidence("screenshot", null, { option: "A" });
      await f.gate(topic, "visual_approval", "didi");
      expect((await f.check("options_attached")).pass).toBe(true);
    });
    it("fails with no options (missing), or no open request", async () => {
      const f = await fixture({ track: "design" });
      await f.gate(topic, "visual_approval", "didi");
      expect((await f.check("options_attached")).detail).toBe("no options attached");
      const g = await fixture({ track: "design" });
      await g.evidence("screenshot", null, { option: "A" });
      expect((await g.check("options_attached")).detail).toMatch(
        /no open visual-approval/,
      );
    });
    it("is not satisfied by another request kind on the topic, or by other evidence", async () => {
      const f = await fixture({ track: "design" });
      await f.evidence("agent_report", null, { summary: "options in Figma" });
      await f.gate(topic, "scope", "didi");
      expect((await f.check("options_attached")).pass).toBe(false);
    });
  });

  describe("approval_recorded", () => {
    it("passes when Didi's latest answer approves, verbatim", async () => {
      const f = await fixture({ track: "design" });
      await f.decision(
        "approval",
        "didi",
        { topicKey: topic, outcome: "approved" },
        "Option A, ship it",
      );
      expect((await f.check("approval_recorded")).pass).toBe(true);
    });
    it("fails with no answer, an empty one, or an approval by someone else", async () => {
      const f = await fixture({ track: "design" });
      expect((await f.check("approval_recorded")).pass).toBe(false);
      await f.decision("approval", "council", { topicKey: topic });
      expect((await f.check("approval_recorded")).pass).toBe(false);
      await f.decision("approval", "didi", { topicKey: topic }, "   ");
      expect((await f.check("approval_recorded")).detail).toMatch(/no verbatim text/);
    });
    it("passes an approval with no words that names the approved option (D-254)", async () => {
      const f = await fixture({ track: "design" });
      await f.decision("approval", "didi", { topicKey: topic, option: "a" }, "");
      expect((await f.check("approval_recorded")).pass).toBe(true);
    });
    it("uses the latest answer: changes requested after an approval wins", async () => {
      const f = await fixture({ track: "design" });
      await f.decision("approval", "didi", { topicKey: topic }, "yes");
      await f.decision(
        "answer",
        "didi",
        { topicKey: topic, outcome: "changes_requested" },
        "bigger",
      );
      expect((await f.check("approval_recorded")).pass).toBe(false);
    });
    it("ignores a reversed approval, and approvals on another topic", async () => {
      const f = await fixture({ track: "design" });
      await f.reverse(await f.decision("approval", "didi", { topicKey: topic }, "yes"));
      await f.decision("approval", "didi", { topicKey: "spend:x" }, "yes");
      expect((await f.check("approval_recorded")).pass).toBe(false);
    });
    it("ignores an answer from before the item entered its state: options a redo threw away (D-231, O-52)", async () => {
      const f = await fixture({ track: "design" });
      await f.decision("approval", "didi", { topicKey: topic }, "Option A");
      await f.enterState("waiting_for_didi");
      expect((await f.check("approval_recorded")).detail).toBe("no answer recorded");
      await f.decision("approval", "didi", { topicKey: topic }, "Option B");
      expect((await f.check("approval_recorded")).pass).toBe(true);
    });
  });

  describe("changes_requested_recorded", () => {
    it("passes when Didi asks for changes or rejects, verbatim", async () => {
      for (const outcome of ["changes_requested", "rejected"]) {
        const f = await fixture({ track: "design" });
        await f.decision("answer", "didi", { topicKey: topic, outcome }, "not this");
        expect((await f.check("changes_requested_recorded")).pass, outcome).toBe(true);
      }
    });
    it("fails on an approval, no answer, or an empty answer", async () => {
      const f = await fixture({ track: "design" });
      expect((await f.check("changes_requested_recorded")).pass).toBe(false);
      await f.decision("approval", "didi", { topicKey: topic }, "yes");
      expect((await f.check("changes_requested_recorded")).pass).toBe(false);
      await f.decision("answer", "didi", { topicKey: topic, outcome: "rejected" }, "");
      expect((await f.check("changes_requested_recorded")).pass).toBe(false);
    });
  });
});

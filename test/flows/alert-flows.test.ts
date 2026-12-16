// Seam: the reconcile flow's alert step (ADR 0124, D-569) on the memory store with the real
// contracts and guards and a fake notifier: one alert for a new blocking question for Didi, none
// again for it, a failed send reported and sent on the next pass, and nothing in dry run or under
// the kill switch. The rules themselves are in test/alerts.test.ts.
import { describe, expect, it } from "vitest";

import { run as reconcileFlow } from "../../flows/reconcile.ts";
import { windmillFlowPage } from "../../flows/lib/windmill.ts";
import { createLibrary } from "../../src/core/library.ts";
import { ALERT_CLICK, createFlowFixture, type FlowFixture } from "./flow-fixture.ts";

async function question(f: FlowFixture) {
  const node = await f.node("in_development");
  return createLibrary(f.deps).openGateRequest({
    projectId: f.projectId,
    nodeId: node.id,
    topicKey: `escalation:${node.id}`,
    kind: "escalation",
    owner: "didi",
    blocking: true,
    payload: { question: "The Council could not resolve this item." },
  });
}

describe("the reconcile flow's push alert (flow: fake notifier, ADR 0124)", () => {
  it("alerts once for a new blocking question for Didi, with the answer form's link", async () => {
    const f = await createFlowFixture();
    await f.live();
    const gate = await question(f);
    const first = await reconcileFlow(f.deps);
    expect(first.alerts).toEqual({ outcome: "sent", alerted: [gate.id], open: 1 });
    expect(f.sentAlerts).toEqual([
      expect.objectContaining({
        message: `1 new question blocks work.\n- escalation ${gate.id}`,
        click: ALERT_CLICK,
        priority: "high",
      }),
    ]);
    const second = await reconcileFlow(f.deps);
    expect(second.alerts).toEqual({ outcome: "nothing_new", open: 1 });
    expect(f.sentAlerts).toHaveLength(1);
  });

  it("reports a failed send as a problem and sends it on the next pass", async () => {
    const f = await createFlowFixture();
    await f.live();
    await question(f);
    f.alertControl.fail = true;
    const failed = await reconcileFlow(f.deps);
    expect(failed.alerts).toMatchObject({ outcome: "not_sent", pending: 1 });
    expect(failed.problems).toContain("the push alert was not sent: ntfy answered 503");
    f.alertControl.fail = false;
    expect((await reconcileFlow(f.deps)).alerts).toMatchObject({ outcome: "sent" });
    expect(f.sentAlerts).toHaveLength(1);
  });

  it("sends nothing in dry run or under the kill switch", async () => {
    const dry = await createFlowFixture();
    await question(dry);
    expect((await reconcileFlow(dry.deps)).alerts).toBeNull();
    const killed = await createFlowFixture();
    await killed.live();
    await question(killed);
    await killed.killed();
    expect((await reconcileFlow(killed.deps)).alerts).toBeNull();
    expect([...dry.sentAlerts, ...killed.sentAlerts]).toEqual([]);
  });
});

describe("a flow's page in Windmill (unit: the Windmill binding, ADR 0124)", () => {
  it("is the public address's flow page in the workspace, or null", () => {
    const env = { BASE_URL: "https://app.windmill.dev", WM_WORKSPACE: "foreman" };
    expect(windmillFlowPage(env, "f/foreman/answer_request")).toBe(
      "https://app.windmill.dev/flows/get/f/foreman/answer_request?workspace=foreman",
    );
    expect(
      windmillFlowPage({ ...env, BASE_URL: "https://w.example/" }, "f/foreman/x"),
    ).toBe("https://w.example/flows/get/f/foreman/x?workspace=foreman");
    expect(windmillFlowPage({ WM_WORKSPACE: "foreman" }, "f/foreman/x")).toBeNull();
    expect(
      windmillFlowPage({ ...env, BASE_URL: "http://w.example" }, "f/foreman/x"),
    ).toBeNull();
    expect(windmillFlowPage(env, "../x")).toBeNull();
  });
});

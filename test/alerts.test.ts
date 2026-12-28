// Seam: unit, on the memory store with a fake notifier (ADR 0124, D-570): which requests alert,
// that each alerts once, that a failed send marks nothing, and what an alert carries and leaves
// out. The reconcile pass's step is in test/flows/alert-flows.test.ts.
import { describe, expect, it } from "vitest";

import {
  createQuestionAlerts,
  MAX_LISTED_QUESTIONS,
  questionAlert,
  type Alert,
} from "../src/core/alerts.ts";
import { createMemoryStore } from "../src/core/memory-store.ts";
import type { Closure, GateRequest, Node, Store } from "../src/core/store.ts";

const AT = new Date("2026-12-16T12:00:00Z");
const CLICK =
  "https://windmill.example/flows/get/f/foreman/answer_request?workspace=foreman";

function request(store: Store, id: string, change: Partial<GateRequest> = {}) {
  return store.insertGateRequest({
    id,
    projectId: "p1",
    nodeId: null,
    topicKey: `escalation:${id}`,
    kind: "escalation",
    owner: "didi",
    blocking: true,
    payload: { question: "The Council could not resolve this item." },
    approvalUrl: null,
    status: "open",
    decisionId: null,
    supersededBy: null,
    createdAt: AT,
    answeredAt: null,
    lastNotifiedAt: null,
    ...change,
  });
}

async function setup() {
  const closures: Closure[] = [];
  const store = createMemoryStore(closures);
  await store.insertProject({
    id: "p1",
    slug: "app",
    name: "App",
    repo: "didi-build/app",
  } as Parameters<Store["insertProject"]>[0]);
  const sent: Alert[] = [];
  const control = { fail: false };
  const alerts = createQuestionAlerts({
    store,
    clock: { now: () => AT },
    notifier: {
      send: async (a) => {
        if (control.fail) throw new Error("ntfy answered 503");
        sent.push(a);
      },
    },
    answerFormUrl: CLICK,
  });
  return { store, closures, sent, control, alerts };
}

describe("push alerts for Didi's questions (unit, ADR 0124)", () => {
  it("alerts once for each blocking question for Didi, and never for the others", async () => {
    const t = await setup();
    await request(t.store, "a");
    await request(t.store, "council", { owner: "council" });
    await request(t.store, "advisory", { blocking: false });
    expect(await t.alerts.pass()).toEqual({ outcome: "sent", alerted: ["a"], open: 1 });
    expect(t.sent).toEqual([
      {
        title: "Foreman needs your answer",
        message: "1 new question blocks work.\n- escalation a",
        click: CLICK,
        priority: "high",
      },
    ]);
    expect((await t.store.getGateRequest("a"))?.lastNotifiedAt).toEqual(AT);
    expect(await t.alerts.pass()).toEqual({ outcome: "nothing_new", open: 1 });
    expect(t.sent).toHaveLength(1);

    await request(t.store, "b", { kind: "scope" });
    await t.alerts.pass();
    expect(t.sent[1]?.message).toBe(
      "1 new question blocks work. 2 wait for you in all.\n- scope b",
    );
  });

  it("sends nothing about a closed plan or an archived project (ADR 0134)", async () => {
    const t = await setup();
    await t.store.insertNode({ id: "n1", projectId: "p1" } as Node);
    await request(t.store, "a", { nodeId: "n1" });
    const mark = { workId: null, projectId: null, reason: "", at: AT };
    for (const closure of [
      { ...mark, workId: "n1", mark: "wont_do" },
      { ...mark, projectId: "p1", mark: "archived" },
    ] as const) {
      t.closures.push(closure);
      expect(await t.alerts.pass()).toEqual({ outcome: "nothing_new", open: 0 });
      t.closures.pop();
    }
    expect(await t.alerts.pass()).toMatchObject({ alerted: ["a"] });
  });

  it("marks nothing when the send fails, so the next pass sends again", async () => {
    const t = await setup();
    await request(t.store, "a");
    t.control.fail = true;
    expect(await t.alerts.pass()).toEqual({
      outcome: "not_sent",
      pending: 1,
      open: 1,
      problem: "ntfy answered 503",
    });
    expect((await t.store.getGateRequest("a"))?.lastNotifiedAt).toBeNull();
    t.control.fail = false;
    expect(await t.alerts.pass()).toMatchObject({ outcome: "sent", alerted: ["a"] });
  });

  it("lists the oldest few by kind and id, counts the rest, and carries no question text", () => {
    const fresh = Array.from({ length: MAX_LISTED_QUESTIONS + 2 }, (_, i) => ({
      id: `r${i}`,
      kind: "escalation",
      createdAt: new Date(AT.getTime() + (10 - i) * 1000),
      payload: { question: "secret plan text" },
    })) as unknown as GateRequest[];
    const alert = questionAlert(fresh, fresh.length, null);
    const lines = alert.message.split("\n");
    expect(lines[0]).toBe(`${fresh.length} new questions block work.`);
    expect(lines[1]).toBe(`- escalation r${fresh.length - 1}`);
    expect(lines.at(-1)).toBe("and 2 more");
    expect(alert.message).not.toContain("secret plan text");
    expect(alert.click).toBeNull();
  });
});

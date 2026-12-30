// Seam: "Build it" on the runner's side (flow, ADR 0129), on the memory store with both machines'
// real contracts and guards, and a fake repo map and agent runtime. One tap on a thread's plan
// becomes an approved plan and a Triage run, once, whichever of the build flow and the reconcile
// pass takes it. Synthetic data only.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import { run as buildFlow } from "../../flows/build-from-chat.ts";
import { run as reconcileFlow } from "../../flows/reconcile.ts";
import type { ChatRecord } from "../../src/core/app-chats.ts";
import { chatEvents, didi, said } from "../../src/core/chat-testing.ts";
import { chatPlanHash } from "../../src/core/chat.ts";
import { createMemoryStore } from "../../src/core/memory-store.ts";
import type { Closure } from "../../src/core/store.ts";
import { latestSubmission, planApprovalTopic } from "../../src/core/plans.ts";
import { repoMapBrief } from "../../src/core/repo-map.ts";
import type { Node } from "../../src/core/store.ts";
import { REPO } from "../reconcile-fixture.ts";
import { REPO_MAP } from "../triage-fixture.ts";
import { createFlowFixture, type FlowFixture } from "./flow-fixture.ts";

const PLAN = {
  settled: [{ persona: "product" as const, text: "One file" }],
  draft: {
    title: "Export settings as a file",
    plan: "Add an export button to the settings page.",
    productDirection: "Settings stay on one page.",
    changesUi: true,
  },
  ready: true,
};

async function tapped(over: Partial<ChatRecord> = {}) {
  const closures: Closure[] = [];
  const f = await createFlowFixture({ store: createMemoryStore(closures) });
  const read = f.clock.now;
  f.clock.now = () => {
    f.advanceMinutes(1 / 60);
    return read();
  };
  await f.live();
  f.repoMaps.put(REPO, REPO_MAP);
  const id = randomUUID();
  f.threads.push({
    id,
    projectId: f.projectId,
    title: "Export",
    createdAt: new Date(0),
    events: chatEvents(
      didi("Export my settings"),
      said("product", 1, "Which format?"),
      didi("JSON"),
    ),
    plan: PLAN,
    planVersion: 1,
    costUsd: 0,
    build: { planVersion: 1, hash: chatPlanHash(PLAN), startedAnyway: false },
    projectTaps: [],
    ...over,
  });
  return { f, id, closures };
}

const ideas = (f: FlowFixture) =>
  f.store
    .listNodes({ projectId: f.projectId })
    .then((nodes) => nodes.filter(({ type }) => type === "idea"));

describe("a tap on Build it", () => {
  it("is Didi's approval of that plan: its idea has the thread's id, and Triage starts", async () => {
    const { f, id } = await tapped();
    expect(await buildFlow(f.deps)).toEqual({
      answers: [],
      heldBy: null,
      builds: [{ threadId: id, outcome: "accepted" }],
      projects: [],
    });

    expect(await ideas(f)).toMatchObject([
      { id, title: PLAN.draft.title, body: { source: "app_thread" } },
    ]);
    expect((await latestSubmission(f.store, id))?.payload).toMatchObject({
      plan: PLAN.draft.plan,
      planHash: chatPlanHash(PLAN),
      answers: [
        { question: "What is the idea?", answer: "Export my settings" },
        { question: "Which format?", answer: "JSON" },
      ],
    });
    const decisions = await f.store.listDecisionsForNode(id);
    expect(decisions).toContainEqual(
      expect.objectContaining({
        kind: "approval",
        byActor: "didi",
        scope: expect.objectContaining({ via: "app", outcome: "approved" }),
      }),
    );
    expect(decisions).toContainEqual(
      expect.objectContaining({
        textVerbatim: PLAN.draft.plan,
        scope: expect.objectContaining({ kind: "plan_accepted", acceptedBy: "didi" }),
      }),
    );
    expect(await f.store.listRuns({ nodeId: id })).toMatchObject([{ bot: "triage" }]);
    // Triage read the code's map, so the next thread of the project knows the code (D-602).
    expect(f.summaries.get(f.projectId)).toMatchObject({
      commitSha: REPO_MAP.commitSha,
      text: repoMapBrief(REPO_MAP),
    });
  });

  it("starts Triage also when the code's summary cannot be kept", async () => {
    const { f } = await tapped();
    f.deps.projectSummaries.save = () => Promise.reject(new Error("no such table"));
    expect((await buildFlow(f.deps)).builds).toMatchObject([{ outcome: "accepted" }]);
  });

  it("makes one idea however often it is taken", async () => {
    const { f, id } = await tapped();
    await buildFlow(f.deps);
    expect((await buildFlow(f.deps)).builds).toEqual([]);
    expect((await reconcileFlow(f.deps)).threadBuilds).toEqual([]);
    expect(await ideas(f)).toHaveLength(1);
    expect(
      await f.store.listGateRequests(f.projectId, planApprovalTopic(id)),
    ).toHaveLength(1);
  });

  it("is taken by the reconcile pass when no flow was started", async () => {
    const { f, id } = await tapped();
    expect((await reconcileFlow(f.deps)).threadBuilds).toEqual([
      { threadId: id, outcome: "accepted" },
    ]);
  });

  it.each(["kill_switch", "dry_run"])(
    "waits while %s holds the runner",
    async (key) => {
      const { f } = await tapped();
      await f.setting(key, true);
      expect(await buildFlow(f.deps)).toEqual({
        answers: [],
        heldBy: key,
        builds: [],
        projects: [],
      });
      expect(await ideas(f)).toEqual([]);
      await f.setting(key, false);
      expect((await buildFlow(f.deps)).builds).toMatchObject([{ outcome: "accepted" }]);
    },
  );

  it("waits while its project is paused", async () => {
    const { f } = await tapped();
    await f.setting("paused_projects", [f.projectId]);
    expect((await buildFlow(f.deps)).builds).toEqual([]);
    expect(await ideas(f)).toEqual([]);
    await f.setting("paused_projects", []);
    expect((await buildFlow(f.deps)).builds).toMatchObject([{ outcome: "accepted" }]);
  });

  describe("on a plan that waits for other work (ADR 0135)", () => {
    /** The tapped plan waits for an idea whose items are in `states`. */
    async function waitsFor(states: string[], startedAnyway = false) {
      const first = randomUUID();
      const plan = { ...PLAN, draft: { ...PLAN.draft, waitsOn: [first] } };
      const build = { planVersion: 1, hash: chatPlanHash(plan), startedAnyway };
      const { f, id, closures } = await tapped({ plan, build });
      const put = async (over: Pick<Node, "id" | "type" | "state">) => {
        const at = f.clock.now();
        await f.store.insertNode({
          projectId: f.projectId,
          track: over.type === "idea" ? null : "code",
          substate: null,
          ownerRole: "runner",
          title: "The work before",
          body: {},
          hold: false,
          agentReady: true,
          stale: false,
          blockedReason: null,
          stateSince: at,
          linearIssueId: null,
          linearStatusSynced: null,
          version: 1,
          createdAt: at,
          updatedAt: at,
          ...over,
        });
      };
      await put({ id: first, type: "idea", state: "handed_off" });
      for (const state of states) {
        const item = randomUUID();
        await put({ id: item, type: "work_item", state });
        await f.store.insertEdge({
          id: randomUUID(),
          fromNode: first,
          toNode: item,
          type: "split_into",
          createdAt: f.clock.now(),
        });
      }
      const mark = { workId: null, projectId: null, reason: "", at: f.clock.now() };
      const close = (over: Partial<Closure> & Pick<Closure, "mark">) =>
        closures.push({ ...mark, ...over });
      return { f, id, first, close };
    }

    it.each([
      ["is not split yet", []],
      ["has an item to go", ["done", "in_development"]],
      ["was cancelled", ["cancelled"]],
    ])("keeps the tap while that work %s", async (_what, states) => {
      const { f } = await waitsFor(states);
      expect((await buildFlow(f.deps)).builds).toEqual([]);
      expect((await reconcileFlow(f.deps)).threadBuilds).toEqual([]);
    });

    it("starts it once that work is done", async () => {
      const { f, id } = await waitsFor(["done", "cancelled"]);
      expect((await buildFlow(f.deps)).builds).toEqual([
        { threadId: id, outcome: "accepted" },
      ]);
    });

    it("goes by how Didi closed that work (ADR 0134)", async () => {
      const dropped = await waitsFor(["in_development"]);
      dropped.close({ workId: dropped.first, mark: "wont_do" });
      expect((await buildFlow(dropped.f.deps)).builds).toEqual([]);

      const { f, id, first, close } = await waitsFor(["in_development"]);
      close({ workId: first, mark: "already_done" });
      expect((await buildFlow(f.deps)).builds).toEqual([
        { threadId: id, outcome: "accepted" },
      ]);
    });

    it("starts it when Didi says so, whatever became of that work", async () => {
      const { f, id } = await waitsFor(["cancelled"], true);
      expect((await buildFlow(f.deps)).builds).toEqual([
        { threadId: id, outcome: "accepted" },
      ]);
    });
  });

  it("waits while its thread is closed or its project archived (ADR 0134)", async () => {
    const { f, id, closures } = await tapped();
    const mark = { workId: null, projectId: null, reason: "", at: f.clock.now() };
    for (const closure of [
      { ...mark, workId: id, mark: "wont_do" },
      { ...mark, projectId: f.projectId, mark: "archived" },
    ] as const) {
      closures.push(closure);
      expect((await buildFlow(f.deps)).builds).toEqual([]);
      closures.pop();
    }
    expect((await buildFlow(f.deps)).builds).toMatchObject([{ outcome: "accepted" }]);
  });

  it("goes on after a run that was cut short once the idea was there", async () => {
    const { f, id } = await tapped();
    const { transaction } = f.store;
    let calls = 0;
    f.store.transaction = (work) => {
      calls += 1;
      if (calls === 2) throw new Error("the connection was lost");
      return transaction.call(f.store, work) as ReturnType<typeof work>;
    };
    expect((await buildFlow(f.deps)).builds).toEqual([
      { threadId: id, outcome: "failed" },
    ]);
    f.store.transaction = transaction;
    expect((await f.store.getNode(id))?.state).toBe("submitted");
    expect((await buildFlow(f.deps)).builds).toMatchObject([{ outcome: "accepted" }]);
    expect(await ideas(f)).toHaveLength(1);
  });

  it("is refused when the stored plan is not the one Didi saw, and stops no other", async () => {
    const { f } = await tapped({
      build: { planVersion: 1, hash: "0".repeat(64), startedAnyway: false },
    });
    const [first] = f.threads;
    const other = randomUUID();
    f.threads.push({
      ...first!,
      id: other,
      build: { planVersion: 1, hash: chatPlanHash(PLAN), startedAnyway: false },
    });
    expect((await buildFlow(f.deps)).builds).toEqual([
      {
        threadId: first!.id,
        outcome: "refused",
        problem: "the plan is not the one Didi approved",
      },
      { threadId: other, outcome: "accepted" },
    ]);
    expect(await ideas(f)).toMatchObject([{ id: other }]);
  });
});

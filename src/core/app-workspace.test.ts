// Seam: how stored records become what the app shows (ADR 0126), unit on plain records. No
// database and no HTTP: test/db/app-store.test.ts covers the reads, test/app-server.test.ts the
// routes. Made-up data only.
import { describe, expect, it } from "vitest";

import type { ChatRecord } from "./app-chats.ts";
import {
  appWorkspace,
  type AppNode,
  type AppRecords,
  type AppRequest,
} from "./app-workspace.ts";
import { NO_PLAN } from "./chat.ts";
import { canWaitFor } from "./plan-waits.ts";
import type { Closure } from "./store.ts";

const NOW = new Date("2026-12-22T03:30:00Z");
let minute = 0;
const later = () => new Date(Date.UTC(2026, 11, 1, 0, minute++));

function node(id: string, over: Partial<AppNode> = {}): AppNode {
  return {
    id,
    projectId: "p1",
    type: "work_item",
    track: "code",
    state: "ready_for_dev",
    title: `Item ${id}`,
    createdAt: later(),
    escalatedFrom: null,
    ...over,
  };
}
const idea = (id: string, state = "handed_off", over: Partial<AppNode> = {}) =>
  node(id, { type: "idea", track: null, state, title: `Idea ${id}`, ...over });
const split = (fromNode: string, toNode: string) =>
  ({ fromNode, toNode, type: "split_into" }) as const;
function request(id: string, over: Partial<AppRequest> = {}): AppRequest {
  return {
    id,
    projectId: "p1",
    nodeId: null,
    kind: "escalation",
    topicKey: `escalation:${id}`,
    payload: { question: "How should this go on?" },
    answered: false,
    createdAt: later(),
    ...over,
  };
}

function show(over: Partial<AppRecords>) {
  const records: AppRecords = {
    projects: [
      {
        id: "p1",
        slug: "notes",
        name: "Notes",
        deployTarget: "cloudflare",
        objectStorage: false,
      },
    ],
    nodes: [],
    edges: [],
    requests: [],
    runs: [],
    settings: {},
    chats: [],
    closures: [],
    health: [],
    insights: {
      costs: [],
      reports: [],
      usage: { counted: [], deepInfraDays: [], hostingBills: [], serverUse: [] },
      team: {
        reviews: [],
        runs: [],
        modelTest: [],
        modelTestWeeks: [],
        modelsInUse: [],
        modelChoices: [],
      },
      latest: { runs: [], moves: [], deliveries: [], scans: [] },
    },
    ...over,
  };
  return appWorkspace(records, NOW);
}
const works = (over: Partial<AppRecords>) => show(over).workspace.works;

describe("a piece of work", () => {
  it.each([
    ["submitted", null, "planning"],
    ["council_planning", null, "planning"],
    ["triage", null, "building"],
    ["handed_off", null, "building"],
    ["escalated_to_didi", "council_planning", "planning"],
    ["escalated_to_didi", "triage", "building"],
  ])("as an idea in %s (escalated from %s) is %s", (state, escalatedFrom, stage) => {
    expect(works({ nodes: [idea("a", state, { escalatedFrom })] })[0]?.stage).toBe(
      stage,
    );
  });

  it.each(["rejected", "parked"])("does not show a %s idea", (state) => {
    expect(works({ nodes: [idea("a", state)] })).toEqual([]);
  });

  it("is done once every item is done, with cancelled ones left out", () => {
    const nodes = [
      idea("a"),
      node("x", { state: "done" }),
      node("y", { state: "cancelled" }),
    ];
    const edges = [split("a", "x"), split("a", "y")];
    const [work] = works({ nodes, edges });
    expect(work?.stage).toBe("done");
    expect(work?.steps.map(({ id }) => id)).toEqual(["x"]);
    expect(work?.steps[0]?.tasks.every(({ state }) => state === "done")).toBe(true);
  });

  it("goes away when all of its items were cancelled", () => {
    const nodes = [idea("a"), node("x", { state: "cancelled" })];
    expect(works({ nodes, edges: [split("a", "x")] })).toEqual([]);
  });

  it("puts an item after everything that blocks it, whatever their age", () => {
    const nodes = [idea("a"), node("last"), node("middle"), node("first")];
    const edges = [
      ...["last", "middle", "first"].map((id) => split("a", id)),
      { fromNode: "first", toNode: "middle", type: "design_for" } as const,
      { fromNode: "middle", toNode: "last", type: "blocks" } as const,
    ];
    expect(works({ nodes, edges })[0]?.steps.map(({ id }) => id)).toEqual([
      "first",
      "middle",
      "last",
    ]);
  });

  it("takes in the rework of one of its items", () => {
    const nodes = [idea("a"), node("x", { state: "done" }), node("again")];
    const edges = [
      split("a", "x"),
      { fromNode: "again", toNode: "x", type: "reworks" } as const,
    ];
    const shown = works({ nodes, edges });
    expect(shown.map(({ id }) => id)).toEqual(["a"]);
    expect(shown[0]?.stage).toBe("building");
    expect(shown[0]?.steps.map(({ id }) => id)).toEqual(["x", "again"]);
  });

  it("shows an item with no idea as work of its own", () => {
    expect(works({ nodes: [node("x")] })[0]).toMatchObject({
      id: "x",
      stage: "building",
      steps: [{ id: "x" }],
    });
  });

  it("names the personas who ran on it in the order they joined, once each", () => {
    const run = (nodeId: string, bot: string, active = false) => ({
      nodeId,
      bot,
      active,
      firstStartedAt: later(),
    });
    const shown = works({
      nodes: [idea("a"), node("x")],
      edges: [split("a", "x")],
      runs: [
        run("a", "council"),
        run("a", "triage"),
        run("x", "developer"),
        run("x", "qa", true),
      ],
    });
    expect(shown[0]?.team).toEqual(["product", "developer", "quality"]);
    expect(shown[0]?.working).toBe(true);
  });

  it("comes newest first", () => {
    const nodes = [idea("old"), idea("new")];
    expect(works({ nodes }).map(({ id }) => id)).toEqual(["new", "old"]);
  });
});

describe("a plan that waits for other work (ADR 0135)", () => {
  const draft = {
    title: "Later",
    plan: "A box.",
    productDirection: "",
    changesUi: false,
  };
  const thread = (id: string, waitsOn: string[], over: Partial<ChatRecord> = {}) => ({
    id,
    projectId: "p1",
    title: `Thread ${id}`,
    createdAt: later(),
    events: [],
    plan: { settled: [], draft: { ...draft, waitsOn }, ready: true },
    planVersion: 1,
    costUsd: 0,
    build: { planVersion: 1, hash: "h", startedAnyway: false },
    projectTaps: [],
    ...over,
  });
  const nodes = [
    idea("going"),
    node("g", { state: "in_development" }),
    idea("finished"),
    node("f", { state: "done" }),
    idea("stopped"),
    node("s", { state: "cancelled" }),
  ];
  const edges = [split("going", "g"), split("finished", "f"), split("stopped", "s")];
  const waitsOf = (chats: ChatRecord[], id = "t1") =>
    works({ nodes, edges, chats }).find((work) => work.id === id)?.waitsOn;

  it("names what is still to be done, and what never will be", () => {
    const chats = [
      thread("t1", ["going", "finished", "stopped", "t2", "old"]),
      thread("t2", [], { plan: NO_PLAN, build: null }),
    ];
    expect(waitsOf(chats)).toEqual([
      { workId: "going", title: "Idea going", ended: false },
      { workId: "stopped", title: "Idea stopped", ended: true },
      { workId: "t2", title: "Thread t2", ended: false },
      { workId: "old", title: "An older plan", ended: false },
    ]);
  });

  it("goes by Didi's marks on the other work, and drops its own wait once closed", () => {
    const chats = [thread("t1", ["going", "t2"]), thread("t2", [])];
    const marked = (workId: string, mark: Closure["mark"]) =>
      works({
        nodes,
        edges,
        chats,
        closures: [{ workId, projectId: null, mark, reason: "", at: later() }],
      }).find(({ id }) => id === "t1")?.waitsOn;
    expect(marked("going", "already_done")).toMatchObject([{ workId: "t2" }]);
    expect(marked("t2", "wont_do")).toMatchObject([
      { workId: "going", ended: false },
      { workId: "t2", ended: true },
    ]);
    expect(marked("t1", "wont_do")).toEqual([]);
  });

  it("waits for nothing once Didi started it anyway, or once its idea is there", () => {
    const build = { planVersion: 1, hash: "h", startedAnyway: true };
    expect(waitsOf([thread("t1", ["going"], { build })])).toEqual([]);
    expect(waitsOf([thread("finished", ["going"])], "finished")).toEqual([]);
  });

  it("may wait for any work but itself, what waits for it and a lone request", () => {
    const chats = [
      thread("t1", ["going"]),
      thread("t2", ["t1"]),
      thread("t3", ["t2"]),
      thread("t4", []),
    ];
    const all = works({ nodes, edges, chats, requests: [request("r1")] });
    expect(all.map(({ id }) => id)).toContain("r1");
    expect(
      canWaitFor(all, "t1")
        .map(({ id }) => id)
        .sort(),
    ).toEqual(["finished", "going", "t4"]);
  });
});

describe("the tasks of a step", () => {
  const tasksOf = (over: Partial<AppNode>) => {
    const step = works({ nodes: [node("x", over)] })[0]?.steps[0];
    return [step?.persona, step?.tasks.map(({ state }) => state).join(" ")];
  };

  it.each([
    ["blocked", "developer", "todo todo todo"],
    ["ready_for_dev", "developer", "todo todo todo"],
    ["in_development", "developer", "active todo todo"],
    ["in_qa_review", "quality", "done active todo"],
    ["verifying_on_staging", "quality", "done done active"],
  ])("follow a code item in %s", (state, persona, tasks) => {
    expect(tasksOf({ state })).toEqual([persona, tasks]);
  });

  it("name Platform as the builder of an infrastructure item (D-653)", () => {
    expect(tasksOf({ track: "infra", state: "in_development" })).toEqual([
      "platform",
      "active todo todo",
    ]);
  });

  it.each([
    ["ready_for_design_exploration", "designer", "todo todo todo todo todo"],
    ["in_design_exploration", "designer", "active todo todo todo todo"],
    ["waiting_for_didi", "designer", "done active todo todo todo"],
    ["finishing_design", "designer", "done done active todo todo"],
    ["in_qa_review", "quality", "done done done active todo"],
  ])("follow a design item in %s", (state, persona, tasks) => {
    expect(tasksOf({ track: "design", state })).toEqual([persona, tasks]);
  });

  it("stay where an escalated item was", () => {
    expect(
      tasksOf({ state: "escalated_to_council", escalatedFrom: "in_qa_review" }),
    ).toEqual(["quality", "done active todo"]);
  });

  it("leave out one odd item, say which, and keep the rest", () => {
    const nodes = [idea("a"), node("x", { state: "a_new_state" }), node("y")];
    const { workspace, leftOut } = show({
      nodes,
      edges: [split("a", "x"), split("a", "y")],
    });
    expect(workspace.works[0]?.steps.map(({ id }) => id)).toEqual(["y"]);
    expect(leftOut).toEqual([{ nodeId: "x", state: "a_new_state" }]);
  });
});

describe("what needs Didi", () => {
  it("sits on the idea of the item it is about, oldest first", () => {
    const shown = works({
      nodes: [idea("a"), node("x", { track: "design", state: "waiting_for_didi" })],
      edges: [split("a", "x")],
      requests: [
        request("r1", { nodeId: "x", kind: "visual_approval", payload: {} }),
        request("r2", { nodeId: "a" }),
      ],
    });
    expect(shown).toHaveLength(1);
    expect(shown[0]?.needs).toMatchObject([
      { id: "r1", persona: "designer", text: "Pick a design" },
      { id: "r2", persona: "product", text: "How should this go on?" },
    ]);
  });

  it("shows every request, also one about no item or an item that is not loaded", () => {
    const shown = works({
      requests: [request("r1", { kind: "scope" }), request("r2", { nodeId: "gone" })],
    });
    expect(shown.flatMap(({ needs }) => needs.map(({ id }) => id)).sort()).toEqual([
      "r1",
      "r2",
    ]);
  });

  it("keeps a rejected idea on screen while it still asks something", () => {
    const shown = works({
      nodes: [idea("a", "rejected")],
      requests: [request("r1", { nodeId: "a" })],
    });
    expect(shown[0]?.needs).toHaveLength(1);
  });
});

describe("what Didi closed or archived (ADR 0134)", () => {
  const AT = new Date("2026-12-20T10:00:00Z");
  const mark = (over: Partial<Closure>): Closure => ({
    workId: null,
    projectId: null,
    mark: "wont_do",
    reason: "",
    at: AT,
    ...over,
  });

  it("asks nothing for a closed plan, and says how it was closed", () => {
    const [work] = works({
      nodes: [idea("a"), node("x")],
      edges: [split("a", "x")],
      requests: [request("r1", { nodeId: "x" })],
      closures: [mark({ workId: "a", reason: "Not needed" })],
    });
    expect(work).toMatchObject({
      needs: [],
      canClose: false,
      closed: { mark: "wont_do", reason: "Not needed", at: AT.toISOString() },
    });
  });

  it("can close what is open, but not finished work or a request about no item", () => {
    const shown = works({
      nodes: [idea("a"), idea("b"), node("x", { state: "done" })],
      edges: [split("b", "x")],
      requests: [request("r1")],
    });
    expect(new Map(shown.map(({ id, canClose }) => [id, canClose]))).toEqual(
      new Map([
        ["a", true],
        ["b", false],
        ["r1", false],
      ]),
    );
  });

  it("does not bring back a rejected idea because of a request on it", () => {
    const shown = works({
      nodes: [idea("a", "rejected")],
      requests: [request("r1", { nodeId: "a" })],
      closures: [mark({ workId: "a" })],
    });
    expect(shown).toEqual([]);
  });

  it("leaves out an archived project's work and requests, and keeps its name for costs", () => {
    const { projects, works: shown } = show({
      nodes: [idea("a"), idea("b", "handed_off", { projectId: "p2" })],
      requests: [request("r1")],
      closures: [mark({ projectId: "p1", mark: "archived" })],
    }).workspace;
    expect(shown.map(({ id }) => id)).toEqual(["b"]);
    expect(projects).toMatchObject([{ id: "p1", archivedAt: AT.toISOString() }]);
  });
});

describe("the rest of the answer", () => {
  it("uses the day in Toronto, not the UTC one", () => {
    expect(show({}).workspace.today).toBe("2026-12-21");
  });

  it("reads the settings, and says null for one that is not a number", () => {
    const { settings, projects } = show({
      settings: {
        kill_switch: true,
        failure_threshold: 3,
        daily_spend_call_usd: null,
        trusted_docs_hosts: ["a.example", "b.example"],
        package_registries: { notes: ["registry.example"], other: ["no.example"] },
        paused_projects: ["p1"],
      },
    }).workspace;
    expect(settings).toEqual({
      paused: true,
      dryRun: false,
      stuckAfterMinutes: null,
      failedTries: 3,
      dailySpendUsd: null,
      docsSites: 2,
    });
    expect(projects[0]).toEqual({
      id: "p1",
      name: "Notes",
      repository: "didi-build/notes",
      hosting: "Cloudflare",
      hasFileStorage: false,
      packageRegistries: ["registry.example"],
      paused: true,
      archivedAt: null,
      health: null,
    });
  });
});

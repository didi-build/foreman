// Seam: the chat of Foreman's app over HTTP (ADR 0128), with its store in memory and a stand-in for
// the model that answers the Messages API. The real model client, loop, rules and instructions run.
import type Anthropic from "@anthropic-ai/sdk";
import { APIConnectionError, APIError } from "@anthropic-ai/sdk";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AnswerKept } from "../src/adapters/store-postgres/app-store.ts";
import { readChatInstructions } from "../src/adapters/contracts-file/chat.ts";
import { readTeamGuide } from "../src/adapters/contracts-file/team-guide.ts";
import { createChatModel } from "../src/app-server/chat-model.ts";
import { createChat, type Chat } from "../src/app-server/chat.ts";
import type { GoogleSignIn } from "../src/app-server/google.ts";
import { createAppHandler, MAX_MESSAGE_CHARS } from "../src/app-server/handler.ts";
import type { Passkeys } from "../src/app-server/passkeys.ts";
import type { Sessions } from "../src/app-server/sessions.ts";
import type { AppAnswer } from "../src/core/app-answers.ts";
import type { ClosureChange } from "../src/core/closures.ts";
import type { SettingChange } from "../src/core/app-settings.ts";
import type { AppModelInUse } from "../src/core/app-team.ts";
import type { AppMessage } from "../src/core/app-chats.ts";
import {
  appWorkspace,
  type AppRecords,
  type AppWorkspace,
} from "../src/core/app-workspace.ts";
import { asked, didi, said } from "../src/core/chat-testing.ts";
import { chatPlanHash, MAIN_CHAT } from "../src/core/chat.ts";
import type { ProjectEvent } from "../src/core/project-proposals.ts";
import type { Json } from "../src/core/store.ts";
import { createLogger } from "../src/service-kit/logger.ts";
import { startService, type RunningService } from "../src/service-kit/server.ts";
import { createMemoryChatStore, type MemoryChatStore } from "./chat-store-memory.ts";

const ORIGIN = "https://app.example.com";
const NOW = new Date("2026-12-22T15:00:00Z");
const MODEL = "maker/model-1";
const now = () => NOW;

const ROUTING = {
  policy: {
    version: "p.1",
    qaIndependence: "model_id",
    taskTypes: {
      chat: {
        candidates: [{ provider: "deepinfra", model: MODEL, tier: "standard" }],
        onCapacity: "wait",
      },
    },
  } as Json,
  catalog: {
    version: "c.1",
    models: {
      [MODEL]: {
        provider: "deepinfra",
        family: "test",
        tiers: ["standard"],
        pricePerMTok: { standard: { input: 1, cachedInput: 0.1, output: 10 } },
        maxOutputTokens: 16_000,
        resold: false,
        priceSource: "made up",
        priceReadOn: "2026-12-22",
      },
    },
  } as Json,
  providers: { deepinfra: { decision: "D-421", covers: "self_hosted" } } as Json,
  outputNeeds: { chat: 8_000 } as Json,
};

type Request = Anthropic.MessageCreateParamsNonStreaming;
/** What the stand-in answers: a form, or an error it throws. */
type Answer = (request: Request) => Promise<object> | object;

let store: MemoryChatStore;
let chat: Chat;
let buildStarts: number;
let changes: SettingChange[];
let modelChanges: AppModelInUse[];
let isWindmillDown: boolean;
let answers: AppAnswer[];
let answerKept: AnswerKept;
let closures: ClosureChange[];
/** The new projects the runner has recorded. */
let made: AppRecords["projects"];
/** Lets the time between two looks at a new project pass. */
let letTimePass: () => void;
let service: RunningService;
let requests: Request[];
let logs: string[];
let answer: Answer;
let isProxySet: boolean;

/** The last part of a request, which says who speaks. */
const turnOf = ({ messages }: Request): string => {
  const { content } = messages[0]!;
  const last = typeof content === "string" ? undefined : content.at(-1);
  return last?.type === "text" ? last.text : "";
};
const speaker = (request: Request): string =>
  /You speak now as (?:the )?(\w+)/.exec(turnOf(request))?.[1] ?? "nobody";
const conversationOf = ({ messages }: Request): string =>
  JSON.stringify(messages[0]!.content);

const client = {
  messages: {
    async create(request: Request): Promise<Anthropic.Message> {
      requests.push(structuredClone(request));
      const input = await answer(request);
      return {
        content: [{ type: "tool_use", id: "call-1", name: "answer", input }],
        stop_reason: "tool_use",
        usage: { input_tokens: 1000, output_tokens: 100 },
      } as unknown as Anthropic.Message;
    },
  },
};

async function start(): Promise<void> {
  const logger = createLogger("app-server", (line) => logs.push(line));
  const readRecords = async (): Promise<AppRecords> => ({
    projects: [
      {
        id: "p1",
        slug: "notes",
        name: "Notes",
        deployTarget: "cloudflare",
        objectStorage: false,
      },
      ...made,
    ],
    nodes: [],
    edges: [],
    requests: [],
    runs: [],
    settings: {},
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
    chats: structuredClone([...store.chats.values()]),
    closures: [],
    health: [],
  });
  chat = createChat({
    store,
    askModel: createChatModel({
      proxyUrl: isProxySet ? "http://proxy.example:8080" : null,
      readRoutingSettings: () => store.readRoutingSettings(),
      logger,
      clientFor: (baseURL) => {
        expect(baseURL).toBe("http://proxy.example:8080/deepinfra");
        return client;
      },
    }),
    instructions: readChatInstructions(),
    readWorkspace: async () => appWorkspace(await readRecords(), NOW).workspace,
    startBuilds: async () => {
      buildStarts += 1;
      if (isWindmillDown) throw new Error("no answer");
    },
    now,
    wait: () => new Promise((resolve) => (letTimePass = resolve)),
    logger,
  });
  service = await startService({
    name: "app-server",
    port: 0,
    logger,
    handle: createAppHandler({
      store: {
        readRecords,
        changeSetting: async (change) => {
          changes.push(change);
          return !JSON.stringify(change).includes("p9");
        },
        useModel: async (change) => {
          modelChanges.push(change);
          return change.model !== "maker/other";
        },
        addAnswer: async (given) => {
          answers.push(given);
          return answerKept;
        },
        addClosure: async (change) => {
          closures.push(change);
          return change.workId !== "gone";
        },
      },
      sessions: {
        find: async (token: string | undefined) => (token === "good" ? {} : null),
      } as unknown as Sessions,
      google: {} as GoogleSignIn,
      passkeys: {} as Passkeys,
      chat,
      readChat: (id) => store.readChat(id),
      readDrawingPage: (messageId) => store.readDrawingPage(messageId),
      teamGuide: readTeamGuide(),
      ownerAccountId: "1",
      origin: ORIGIN,
      answerPage: "https://windmill.example.com/answer",
      now,
      logger,
    }),
  });
}

beforeEach(async () => {
  requests = [];
  logs = [];
  isProxySet = true;
  buildStarts = 0;
  changes = [];
  modelChanges = [];
  isWindmillDown = false;
  answers = [];
  answerKept = { kept: "added" };
  closures = [];
  made = [];
  letTimePass = () => {};
  answer = () => ({ text: "Hello." });
  store = createMemoryChatStore(ROUTING, now);
  await start();
});
afterEach(async () => {
  chat.stop();
  await service.stop();
});

const call = (path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${service.port}/api/app${path}`, {
    ...init,
    headers: { authorization: "Bearer good", ...init.headers },
  });
const post = (path: string, body: object, init: RequestInit = {}) =>
  call(path, { ...init, method: "POST", body: JSON.stringify(body) });
const send = (chatId: string, text: string, id: string = randomUUID()) =>
  post("/messages", { chatId, id, text });
const workspace = async () => (await (await call("/workspace")).json()) as AppWorkspace;
const shown = async (chatId: string): Promise<AppMessage[]> =>
  (await workspace()).conversations[chatId]?.messages ?? [];
/** The messages in short: who wrote and what. */
const inShort = (messages: AppMessage[]): string[] =>
  messages.map((message) =>
    message.kind === "didi"
      ? `didi: ${message.text}`
      : message.kind === "persona"
        ? `${message.persona}: ${message.text}`
        : message.kind === "joined"
          ? `${message.persona} joined`
          : `failed: ${message.failure}`,
  );

/** A promise to settle from outside, to hold the stand-in's answer. */
function held() {
  let release = () => {};
  const until = new Promise<void>((resolve) => (release = resolve));
  return { until, release };
}

describe("a message to the main chat", () => {
  it("is answered from the status list, and costs what its call cost", async () => {
    store.put("t1", "p1", didi("Search"), said("product", 1, "Which notes?"));
    answer = () => ({ text: "One thread waits for you.", works: ["t1"] });
    expect((await send(MAIN_CHAT, "What needs me?")).status).toBe(204);
    await chat.settled();
    expect(await shown(MAIN_CHAT)).toMatchObject([
      { kind: "didi", text: "What needs me?" },
      { text: "One thread waits for you.", card: { kind: "work", workId: "t1" } },
    ]);
    expect(turnOf(requests[0]!)).toContain("needs Didi: Which notes?");
    expect(store.calls).toMatchObject([
      {
        chatId: MAIN_CHAT,
        persona: "product",
        route: { provider: "deepinfra", model: MODEL },
        requests: 1,
        costUsd: 0.002,
      },
    ]);
  });

  it("opens a thread that starts with Didi's words, and Product goes on there", async () => {
    answer = (request) =>
      turnOf(request).includes("<status>")
        ? {
            text: "I opened a thread.",
            openThread: { projectId: "p1", title: "Search", didisMessages: 1 },
          }
        : { text: "What should it find?" };
    await send(MAIN_CHAT, "I want to search my notes");
    await chat.settled();
    const { works, conversations } = await workspace();
    expect(works).toMatchObject([
      { projectId: "p1", title: "Search", stage: "planning", working: false },
    ]);
    const thread = works[0]!.id;
    expect(conversations[MAIN_CHAT]?.messages.at(-1)).toMatchObject({
      text: "I opened a thread.",
      card: { kind: "work", workId: thread },
    });
    expect(inShort(conversations[thread]!.messages)).toEqual([
      "didi: I want to search my notes",
      "product: What should it find?",
    ]);
  });
});

describe("a thread", () => {
  const DRAFT = {
    title: "Search",
    plan: "Add a box.",
    productDirection: "Find it fast.",
    changesUi: false,
  };

  it("brings the Developer in, and its plan is ready only after that", async () => {
    store.put("t1", "p1");
    answer = (request) => {
      if (speaker(request) === "Developer") return { text: "Simple enough." };
      const wasHeard = conversationOf(request).includes("Simple enough.");
      if (wasHeard) return { text: "Build it?", plan: DRAFT, ready: true };
      // The first try says ready at once, which is refused, and the second asks the Developer.
      return JSON.stringify(request.messages).includes("could not be used")
        ? { text: "One moment.", ask: { persona: "developer", reason: "Is it hard?" } }
        : { text: "Build it?", plan: DRAFT, ready: true };
    };
    await send("t1", "I want to search");
    await chat.settled();
    expect(inShort(await shown("t1"))).toEqual([
      "didi: I want to search",
      "product: One moment.",
      "developer joined",
      "developer: Simple enough.",
      "product: Build it?",
    ]);
    expect((await workspace()).works[0]).toMatchObject({
      stage: "ready",
      team: ["product", "developer"],
      plan: { version: 1, plan: "Add a box." },
      needs: [{ kind: "approval" }],
      chatCostUsd: 0.008,
    });
    expect(store.calls.map(({ requests: sent }) => sent)).toEqual([2, 1, 1]);
    // Every persona's call starts the same, so the provider's cache serves it.
    expect(new Set(requests.map(({ system }) => JSON.stringify(system))).size).toBe(1);
    expect(new Set(requests.map(({ tools }) => JSON.stringify(tools))).size).toBe(1);
  });

  it("does not wait for another thread", async () => {
    store.put("slow", "p1");
    store.put("fast", "p1");
    const slow = held();
    answer = async (request) => {
      if (conversationOf(request).includes("slow one")) await slow.until;
      return { text: "Done." };
    };
    await send("slow", "The slow one");
    await send("fast", "The fast one");
    await expect.poll(async () => inShort(await shown("fast"))).toHaveLength(2);
    expect((await workspace()).conversations.slow).toMatchObject({ typing: "product" });
    slow.release();
    await chat.settled();
    expect(inShort(await shown("slow"))).toHaveLength(2);
  });

  it("answers what Didi adds while a persona is writing", async () => {
    store.put("t1", "p1");
    const first = held();
    answer = async (request) => {
      if (conversationOf(request).includes("And on the web")) return { text: "Both." };
      await first.until;
      return { text: "On the phone?" };
    };
    await send("t1", "Search on the phone");
    await expect.poll(() => requests.length).toBe(1);
    await send("t1", "And on the web");
    first.release();
    await chat.settled();
    expect(inShort(await shown("t1")).slice(2)).toEqual([
      "product: On the phone?",
      "product: Both.",
    ]);
  });

  it("is picked up again after a restart, with the persona whose turn it was", async () => {
    store.put("t1", "p1", didi(), said("product", 1), asked("quality", "product", 1));
    answer = (request) => ({ text: `Is this ${speaker(request)}?` });
    await chat.resume();
    await chat.settled();
    expect(inShort(await shown("t1")).slice(-2)).toEqual([
      "quality: Is this Quality?",
      "product: Is this Product?",
    ]);
  });
});

describe("what a thread knows of its project", () => {
  it("reads the records before the conversation, and the project's other work after it", async () => {
    store.records.accepted.push({
      title: "Tags",
      plan: "Labels on each note.",
      productDirection: null,
      acceptedBy: "didi",
      at: NOW,
    });
    store.put("t1", "p1", didi("Search"));
    store.put("t2", "p1", didi("Something else"));
    store.chats.get("t2")!.title = "Sharing";
    await chat.resume();
    await chat.settled();
    const request = requests.find((sent) => conversationOf(sent).includes("Search"))!;
    const blocks = request.messages[0]!.content as { text: string }[];
    expect(blocks).toHaveLength(3);
    expect(blocks[0]!.text).toContain("Labels on each note.");
    expect(blocks[1]!.text).toContain("Search");
    expect(blocks[2]!.text).toContain("- id t2: Sharing: being planned");
  });

  it("tells the main chat nothing of them", async () => {
    await send(MAIN_CHAT, "Hello");
    await chat.settled();
    expect(conversationOf(requests[0]!)).not.toContain("project_records");
  });
});

describe("a drawing (ADR 0142)", () => {
  const DRAWN = {
    ...said("designer", 1, "Shape it."),
    card: {
      kind: "drawing" as const,
      drawing: {
        title: "Health",
        height: 260,
        parts: [{ name: "Loudest", choices: ["Sentence", "Tile"], first: 0 }],
      },
    },
  };
  let messageId: string;
  beforeEach(() => {
    store.put("t1", "p1", didi("Health"), DRAWN);
    messageId = store.chats.get("t1")!.events.at(-1)!.id;
    store.pages.set(messageId, "<p>The picture</p>");
  });
  const pick = (choices: unknown, over: object = {}, init: RequestInit = {}) =>
    post(
      "/drawings/pick",
      { chatId: "t1", id: randomUUID(), messageId, choices, ...over },
      init,
    );

  it("sends its picture inside a JSON answer, framed", async () => {
    const answered = await call(`/drawings?chatId=t1&messageId=${messageId}`);
    expect(answered.headers.get("content-type")).toContain("application/json");
    const { frame } = (await answered.json()) as { frame: string };
    expect(frame).toContain("content-security-policy");
    expect(frame).toContain("<p>The picture</p>");
    for (const other of [`chatId=main&messageId=${messageId}`, "chatId=t1&messageId=x"])
      expect((await call(`/drawings?${other}`)).status).toBe(404);
  });

  it("takes Didi's pick as a message, once, and the thread answers it", async () => {
    const id = randomUUID();
    expect((await pick([1], { id })).status).toBe(204);
    expect((await pick([1], { id })).status).toBe(204);
    await chat.settled();
    expect(await shown("t1")).toMatchObject([
      { text: "Health" },
      { text: "Shape it.", card: { kind: "drawing", picked: [1], replaced: false } },
      { kind: "didi", text: "My pick for “Health”:\nLoudest: Tile" },
      { persona: "product", text: "Hello." },
    ]);
  });

  it("answers for a pick that does not fit, and for an older drawing", async () => {
    expect((await pick([2])).status).toBe(404);
    expect((await pick("1")).status).toBe(400);
    store.put("t1", "p1", didi("Health"), DRAWN, DRAWN);
    messageId = store.chats.get("t1")!.events[1]!.id;
    expect((await pick([1])).status).toBe(409);
  });

  it("needs a session", async () => {
    const headers = { authorization: "Bearer bad", origin: ORIGIN };
    expect((await call("/drawings", { headers })).status).toBe(401);
    expect((await pick([1], {}, { headers })).status).toBe(401);
  });
});

describe("Build it", () => {
  const PLAN = {
    settled: [],
    draft: {
      title: "Search",
      plan: "A box.",
      productDirection: "Fast.",
      changesUi: false,
    },
    ready: true,
  };
  const tap = (over: object = {}) =>
    post("/works/build", {
      workId: "t1",
      version: 2,
      hash: chatPlanHash(PLAN),
      ...over,
    });
  const work = async () => (await workspace()).works[0];

  beforeEach(() => {
    store.put("t1", "p1", didi("Search"), said("product", 1, "Build it?"));
    Object.assign(store.chats.get("t1")!, { plan: PLAN, planVersion: 2 });
  });

  it("keeps the tap on exactly the plan shown, and tells the runner", async () => {
    const { plan } = (await work())!;
    const shownPlan = { version: plan!.version, hash: plan!.hash };
    expect((await tap(shownPlan)).status).toBe(204);
    expect(store.chats.get("t1")!.build).toEqual({
      planVersion: 2,
      hash: chatPlanHash(PLAN),
      startedAnyway: false,
    });
    expect(buildStarts).toBe(1);
    expect(await work()).toMatchObject({ stage: "building", needs: [] });
    // A second tap makes no second build.
    expect((await tap()).status).toBe(204);
  });

  it.each([
    ["an older version", { version: 1 }, 409],
    ["another plan", { hash: "0".repeat(64) }, 409],
    ["an unknown thread", { workId: "t9" }, 404],
    ["no version", { version: null }, 400],
  ])("starts nothing for %s", async (_what, over, expected) => {
    expect((await tap(over)).status).toBe(expected);
    expect(store.chats.get("t1")!.build).toBeNull();
    expect(buildStarts).toBe(0);
  });

  it("starts nothing for a plan that is not ready", async () => {
    const plan = { ...PLAN, ready: false };
    store.chats.get("t1")!.plan = plan;
    expect((await tap({ hash: chatPlanHash(plan) })).status).toBe(409);
  });

  it("needs a session", async () => {
    const headers = { authorization: "Bearer bad" };
    expect((await post("/works/build", {}, { headers })).status).toBe(401);
  });

  it("keeps the tap when Windmill is down", async () => {
    isWindmillDown = true;
    expect((await tap()).status).toBe(204);
    expect((await work())?.stage).toBe("building");
    expect(logs.join("\n")).toContain("a tap waits for the next pass");
  });

  describe("on a plan that waits for other work (ADR 0135)", () => {
    const start = (workId: unknown) => post("/works/start-anyway", { workId });
    const waiting = { ...PLAN, draft: { ...PLAN.draft, waitsOn: ["t2"] } };

    beforeEach(() => {
      store.put("t2", "p1", didi("Tags"), said("product", 1, "Which?"));
      store.chats.get("t1")!.plan = waiting;
    });
    const shownWork = async () =>
      (await workspace()).works.find(({ id }) => id === "t1");

    it("shows what it waits for, until Didi starts it anyway", async () => {
      await tap({ hash: chatPlanHash(waiting) });
      expect(await shownWork()).toMatchObject({
        stage: "building",
        waitsOn: [{ workId: "t2", ended: false }],
      });
      expect((await start("t1")).status).toBe(204);
      expect(buildStarts).toBe(2);
      expect((await shownWork())?.waitsOn).toEqual([]);
      // A second tap changes nothing.
      expect((await start("t1")).status).toBe(204);
    });

    it.each([
      ["a plan Didi has not approved", "t1", 404],
      ["an unknown thread", "t9", 404],
      ["no thread", null, 400],
    ])("starts nothing for %s", async (_what, workId, expected) => {
      expect((await start(workId)).status).toBe(expected);
      expect(buildStarts).toBe(0);
    });

    it("needs a session", async () => {
      const headers = { authorization: "Bearer bad" };
      expect((await post("/works/start-anyway", {}, { headers })).status).toBe(401);
    });
  });

  it("leaves the plan as it is, and lets the team only talk", async () => {
    await tap();
    answer = (request) =>
      JSON.stringify(request.messages).includes("could not be used")
        ? { text: "That starts as a new idea." }
        : { text: "Changed.", plan: { ...PLAN.draft, plan: "Two boxes." } };
    await send("t1", "Make it two boxes");
    await chat.settled();
    expect(inShort(await shown("t1")).at(-1)).toBe(
      "product: That starts as a new idea.",
    );
    expect((await work())?.plan?.plan).toBe("A box.");
  });
});

describe("the settings", () => {
  const change = (body: object) => post("/settings", body);

  it("pauses one project, and starts nothing", async () => {
    const pause = { name: "paused", value: true, projectId: "p1" };
    expect((await change(pause)).status).toBe(204);
    expect(changes).toEqual([
      { key: "paused_projects", value: { projectId: "p1", paused: true } },
    ]);
    expect(buildStarts).toBe(0);
  });

  it("starts the builds that waited once a pause is lifted, also when Windmill is down", async () => {
    expect((await change({ name: "paused", value: false })).status).toBe(204);
    await vi.waitFor(() => expect(buildStarts).toBe(1));
    isWindmillDown = true;
    const lift = { name: "paused", value: false, projectId: "p1" };
    expect((await change(lift)).status).toBe(204);
    await vi.waitFor(() => expect(buildStarts).toBe(2));
  });

  it("answers for a value it does not take, and for an unknown project", async () => {
    expect((await change({ name: "dryRun", value: false })).status).toBe(400);
    expect(changes).toEqual([]);
    const unknown = { name: "paused", value: true, projectId: "p9" };
    expect((await change(unknown)).status).toBe(404);
  });

  it("needs a session", async () => {
    const headers = { authorization: "Bearer bad" };
    const pause = { name: "paused", value: true };
    expect((await post("/settings", pause, { headers })).status).toBe(401);
    expect(changes).toEqual([]);
  });
});

describe("a job's model (D-667)", () => {
  const use = (body: object) => post("/models", body);

  it("is changed to one the job may use", async () => {
    const change = { job: "qa", model: "maker/model-2" };
    expect((await use(change)).status).toBe(204);
    expect(modelChanges).toEqual([change]);
  });

  it("answers for a model the job may not use, and for no job at all", async () => {
    expect((await use({ job: "qa", model: "maker/other" })).status).toBe(409);
    modelChanges.length = 0;
    expect((await use({ job: "writer", model: "maker/model-2" })).status).toBe(400);
    expect(modelChanges).toEqual([]);
  });

  it("is not changed without a session", async () => {
    const headers = { authorization: "Bearer bad" };
    const change = { job: "qa", model: "maker/model-2" };
    expect((await post("/models", change, { headers })).status).toBe(401);
    expect(modelChanges).toEqual([]);
  });
});

describe("a turn that fails", () => {
  const status = (code: number) =>
    APIError.generate(code, { error: { type: "x" } }, "no", new Headers());

  it.each([
    ["the model cannot be reached", () => new APIConnectionError({}), "unreachable"],
    ["the provider is busy", () => status(529), "unreachable"],
    ["the provider refuses the key", () => status(401), "refused"],
  ])("keeps Didi's message and says so when %s", async (_what, error, failure) => {
    answer = () => {
      throw error();
    };
    expect((await send(MAIN_CHAT, "Hello?")).status).toBe(204);
    await chat.settled();
    expect(inShort(await shown(MAIN_CHAT))).toEqual([
      "didi: Hello?",
      `failed: ${failure}`,
    ]);
    expect(requests).toHaveLength(1);

    answer = () => ({ text: "Here I am." });
    const again = { chatId: MAIN_CHAT, id: randomUUID() };
    expect((await post("/messages/try-again", again)).status).toBe(204);
    await chat.settled();
    expect(inShort(await shown(MAIN_CHAT))).toEqual([
      "didi: Hello?",
      "product: Here I am.",
    ]);
  });

  it("gives up after two answers it cannot use, and counts their cost", async () => {
    answer = () => ({ text: "Look.", works: ["made-up"] });
    await send(MAIN_CHAT, "What is running?");
    await chat.settled();
    expect(inShort(await shown(MAIN_CHAT)).at(-1)).toBe("failed: unusable");
    expect(requests).toHaveLength(2);
    expect(store.calls).toMatchObject([{ requests: 2, costUsd: 0.004 }]);
  });

  it("says that there is no model before the chat is switched on", async () => {
    chat.stop();
    await service.stop();
    isProxySet = false;
    await start();
    await send(MAIN_CHAT, "Hello?");
    await chat.settled();
    expect(inShort(await shown(MAIN_CHAT)).at(-1)).toBe("failed: no_model");
    expect(requests).toHaveLength(0);
  });

  it("logs no message, neither Didi's nor the model's", async () => {
    answer = () => ({ text: "A private answer", works: ["a-private-id"] });
    await send(MAIN_CHAT, "A private question");
    await chat.settled();
    expect(logs.join("\n")).toContain("unusable");
    expect(logs.join("\n")).not.toContain("private");
  });
});

describe("the message routes", () => {
  it("store a message that is sent twice once", async () => {
    const id = randomUUID();
    await Promise.all([send(MAIN_CHAT, "Hello", id), send(MAIN_CHAT, "Hello", id)]);
    await chat.settled();
    expect(inShort(await shown(MAIN_CHAT))).toEqual(["didi: Hello", "product: Hello."]);
  });

  it.each([
    ["no text", { chatId: MAIN_CHAT, id: randomUUID(), text: "  " }, 400],
    [
      "too much text",
      { chatId: MAIN_CHAT, id: randomUUID(), text: "x".repeat(MAX_MESSAGE_CHARS + 1) },
      400,
    ],
    ["no id", { chatId: MAIN_CHAT, text: "Hello" }, 400],
    ["no such conversation", { chatId: "t9", id: randomUUID(), text: "Hello" }, 404],
  ])("refuse a message with %s", async (_what, body, expected) => {
    expect((await post("/messages", body)).status).toBe(expected);
    expect(await shown(MAIN_CHAT)).toEqual([]);
  });

  it("take the longest message in any script", async () => {
    expect((await send(MAIN_CHAT, "語".repeat(MAX_MESSAGE_CHARS))).status).toBe(204);
  });

  it("need a session, and Foreman's own page in a browser", async () => {
    const body = { chatId: MAIN_CHAT, id: randomUUID(), text: "Hello" };
    const signedOut = { headers: { authorization: "Bearer bad" } };
    expect((await post("/messages", body, signedOut)).status).toBe(401);
    const other = {
      headers: {
        authorization: "",
        cookie: "__Host-foreman=good",
        origin: "https://other.example.com",
      },
    };
    expect((await post("/messages", body, other)).status).toBe(403);
    expect(await shown(MAIN_CHAT)).toEqual([]);
  });

  it("give older messages page by page", async () => {
    store.put("t1", "p1", ...Array.from({ length: 130 }, (_, i) => didi(`${i}`)));
    const { messages } = (await workspace()).conversations.t1!;
    const page = async (before: string) =>
      (await (await call(`/messages?chatId=t1&before=${before}`)).json()) as {
        messages: AppMessage[];
        hasOlder: boolean;
      };
    const second = await page(messages[0]!.id);
    expect(inShort(second.messages)).toHaveLength(60);
    expect(inShort(second.messages).at(-1)).toBe("didi: 69");
    expect(second.hasOlder).toBe(true);
    const third = await page(second.messages[0]!.id);
    expect(inShort(third.messages)).toHaveLength(10);
    expect(third.hasOlder).toBe(false);
    expect((await call("/messages?chatId=t1&before=none")).status).toBe(404);
  });
});

describe("a request that waits for news", () => {
  const wait = async (tag: string) => {
    const response = await call("/workspace?wait=1", {
      headers: { "if-none-match": tag },
    });
    return { status: response.status, text: await response.text() };
  };

  it("answers as soon as a message is there", async () => {
    const tag = (await call("/workspace")).headers.get("etag") ?? "";
    const began = Date.now();
    const waiting = wait(tag);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await send(MAIN_CHAT, "Hello");
    const { status, text } = await waiting;
    expect(status).toBe(200);
    expect(text).toContain("Hello");
    // Well before it would have looked again by itself.
    expect(Date.now() - began).toBeLessThan(2_000);
  });

  it("answers at once when the app is behind, or when it does not wait", async () => {
    expect((await wait('"old"')).status).toBe(200);
    const tag = (await call("/workspace")).headers.get("etag") ?? "";
    const response = await call("/workspace", { headers: { "if-none-match": tag } });
    expect(response.status).toBe(304);
  });

  it("ends when the service stops", async () => {
    const tag = (await call("/workspace")).headers.get("etag") ?? "";
    const waiting = wait(tag);
    await new Promise((resolve) => setTimeout(resolve, 100));
    chat.stop();
    expect((await waiting).status).toBe(304);
  });
});

describe("an answer to a request (ADR 0131)", () => {
  const ANSWER = {
    requestId: randomUUID(),
    choice: "approve",
    options: ["rows"],
    words: "Rows it is",
  };
  const give = (over: object = {}, init: RequestInit = {}) =>
    post("/requests/answer", { ...ANSWER, ...over }, init);

  it("is kept, and the runner is told", async () => {
    expect((await give()).status).toBe(204);
    expect(answers).toEqual([ANSWER]);
    expect(buildStarts).toBe(1);
    expect(logs.join("\n")).not.toContain(ANSWER.words);
  });

  it("is kept when Windmill is down", async () => {
    isWindmillDown = true;
    expect((await give()).status).toBe(204);
  });

  it("shows at once to an app that waits for news", async () => {
    const tag = (await call("/workspace")).headers.get("etag")!;
    const asked = Date.now();
    const waiting = call("/workspace?wait=1", { headers: { "if-none-match": tag } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    store.put("t1", "p1", didi("A change the app sees"));
    await give();
    expect((await waiting).status).toBe(200);
    expect(Date.now() - asked).toBeLessThan(2_000);
  });

  it.each([
    [{ kept: "closed" } as const, 409, "already answered"],
    [{ kept: "refused", problem: "Say why." } as const, 422, "Say why."],
  ])("starts nothing when it is %o", async (kept, status, error) => {
    answerKept = kept;
    const reply = await give();
    expect(reply.status).toBe(status);
    expect(await reply.json()).toEqual({ error });
    expect(buildStarts).toBe(0);
  });

  it.each([{ choice: "Approve" }, { requestId: "r1" }, { options: null }])(
    "refuses %j",
    async (over) => {
      expect((await give(over)).status).toBe(400);
      expect(answers).toEqual([]);
    },
  );

  it("needs a session", async () => {
    const headers = { authorization: "Bearer bad" };
    expect((await give({}, { headers })).status).toBe(401);
    expect(answers).toEqual([]);
  });
});

describe("closing and archiving (ADR 0134)", () => {
  const CLOSED = { workId: "t1", mark: "wont_do", reason: "Not needed" };
  const mark = (fields: object, init: RequestInit = {}) =>
    post("/closures", fields, init);

  it("keeps the mark without starting a run, and logs no words", async () => {
    expect((await mark(CLOSED)).status).toBe(204);
    expect(closures).toEqual([{ ...CLOSED, projectId: null }]);
    expect(buildStarts).toBe(0);
    expect(logs.join("\n")).not.toContain(CLOSED.reason);
  });

  it("tells the runner that a plan is already done, since another may wait for it", async () => {
    expect((await mark({ ...CLOSED, mark: "already_done" })).status).toBe(204);
    expect(buildStarts).toBe(1);
  });

  it.each([{ workId: "t1" }, { projectId: "p1" }])(
    "tells the runner once %j is open again, since a build may wait",
    async (subject) => {
      expect((await mark({ ...subject, mark: "reopened" })).status).toBe(204);
      expect(buildStarts).toBe(1);
    },
  );

  it("says when there is no such plan, and refuses what is no mark", async () => {
    expect((await mark({ ...CLOSED, workId: "gone" })).status).toBe(404);
    expect((await mark({ ...CLOSED, mark: "archived" })).status).toBe(400);
    expect(closures).toHaveLength(1);
  });

  it("needs a session", async () => {
    const headers = { authorization: "Bearer bad" };
    expect((await mark(CLOSED, { headers })).status).toBe(401);
    expect(closures).toEqual([]);
  });
});

describe("Create project (ADR 0139)", () => {
  const NEW = {
    name: "Garden Notes",
    slug: "garden-notes",
    purpose: "Shared notes for a garden club.",
    personalData: true,
    files: true,
    ideaTitle: "Share notes and photos",
    didisMessages: 1,
  };
  const WORDS = "I want an app where my garden club shares notes";
  const tap = (messageId: unknown) => post("/projects/create", { messageId });
  /** Every card of a new project in the main chat, with its message's id. */
  const cards = async () =>
    (await shown(MAIN_CHAT)).flatMap((message) =>
      message.kind === "persona" && message.card?.kind === "newProject"
        ? [{ id: message.id, ...message.card }]
        : [],
    );
  /** What the runner writes down, which is tested in test/flows/project-taps.test.ts. */
  const happens = (kind: ProjectEvent["kind"], reason: string | null = null) => {
    const known = store.chats.get(MAIN_CHAT)!.projectTaps.at(-1)!;
    known.events.push({ try: known.tries, kind, reason, at: NOW });
  };
  const propose = async (over: object = {}, words = WORDS) => {
    answer = (request) =>
      turnOf(request).includes("<status>")
        ? { text: "Is the name right?", newProject: { ...NEW, ...over } }
        : { text: "Who should see a note?" };
    await send(MAIN_CHAT, words);
    await vi.waitFor(async () => expect((await cards()).at(-1)?.state).toBe("open"));
    return (await cards()).at(-1)!.id;
  };

  it("shows the card, keeps one tap on it, and tells the runner", async () => {
    const id = await propose();
    expect(await cards()).toEqual([
      {
        id,
        kind: "newProject",
        name: "Garden Notes",
        purpose: "Shared notes for a garden club.",
        address: "garden-notes.didi.build",
        holdsPersonalData: true,
        storesFiles: true,
        state: "open",
        steps: [],
        problem: null,
      },
    ]);
    expect((await tap(id)).status).toBe(204);
    expect((await tap(id)).status).toBe(204);
    expect(store.chats.get(MAIN_CHAT)!.projectTaps).toMatchObject([
      { messageId: id, tries: 1 },
    ]);
    expect(buildStarts).toBe(2);
    expect(await cards()).toMatchObject([
      { state: "making", steps: [{ done: false }, {}, {}, {}] },
    ]);
  });

  it("opens the first thread with Didi's words once the project is recorded", async () => {
    const id = await propose();
    await tap(id);
    expect((await workspace()).works).toEqual([]);
    made.push({
      id: "id-of-garden-notes",
      slug: "garden-notes",
      name: "Garden Notes",
      deployTarget: "cloudflare",
      objectStorage: true,
    });
    happens("recorded");
    letTimePass();
    await vi.waitFor(async () =>
      expect(inShort(await shown(id))).toEqual([
        `didi: ${WORDS}`,
        "product: Who should see a note?",
      ]),
    );
    expect((await shown(MAIN_CHAT)).at(-1)).toMatchObject({
      text: "I opened a thread for the first plan.",
      card: { kind: "work", workId: id },
    });
    expect((await workspace()).works).toMatchObject([
      { projectId: "id-of-garden-notes", title: "Share notes and photos" },
    ]);
    letTimePass();
    await vi.waitFor(() => expect(store.chats.size).toBe(2));
  });

  it("takes no tap on a card that Didi had corrected", async () => {
    const old = await propose();
    await propose({ slug: "plant-notes" }, "Call it Plant Notes");
    expect((await tap(old)).status).toBe(409);
    expect(await cards()).toMatchObject([{ state: "replaced" }, { state: "open" }]);
    expect(buildStarts).toBe(0);
  });

  it("tries again only after a stop, and not with a name that is taken", async () => {
    const id = await propose();
    await tap(id);
    happens("stopped", "create_refused");
    expect((await cards())[0]).toMatchObject({
      state: "stopped",
      problem: { canTryAgain: true },
    });
    expect((await tap(id)).status).toBe(204);
    expect(store.chats.get(MAIN_CHAT)!.projectTaps[0]!.tries).toBe(2);
    expect((await cards())[0]).toMatchObject({ state: "making", problem: null });
    happens("stopped", "name_in_use");
    expect((await tap(id)).status).toBe(409);
    expect((await cards())[0]?.problem).toEqual({
      text: "This name is already taken. Tell Product another one.",
      canTryAgain: false,
    });
    await send(MAIN_CHAT, "Which name was it?");
    await vi.waitFor(() =>
      expect(turnOf(requests.at(-1)!)).toContain(
        "- Garden Notes, garden-notes.didi.build: stopped: This name is already taken.",
      ),
    );
  });

  it.each([
    ["a message that is no such card", randomUUID(), 404],
    ["no message", undefined, 400],
  ])("answers for %s", async (_what, id, expected) => {
    expect((await tap(id)).status).toBe(expected);
    expect(buildStarts).toBe(0);
  });

  it("needs a session", async () => {
    const headers = { authorization: "Bearer bad" };
    expect((await post("/projects/create", {}, { headers })).status).toBe(401);
  });
});

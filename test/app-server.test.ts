// Seam: the app service over real HTTP, in process (ADR 0126), with a store in memory and a
// stand-in for Google that signs with its own key. What is covered: only Didi's account gets in,
// each check on Google's answer refuses on its own, a request with no valid session gets no data,
// a session ends when it should, and nothing secret is logged. The role's rights in Postgres are
// in test/db/app-store.test.ts. Made-up accounts only.
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { format } from "prettier";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { readTeamGuide } from "../src/adapters/contracts-file/team-guide.ts";
import type { AppSession } from "../src/adapters/store-postgres/app-store.ts";
import {
  createGoogleSignIn,
  GOOGLE_KEYS_URL,
  GOOGLE_TOKEN_URL,
} from "../src/app-server/google.ts";
import {
  ANDROID_RETURN,
  createAppHandler,
  SIGN_INS_PER_MINUTE,
} from "../src/app-server/handler.ts";
import type { Passkeys } from "../src/app-server/passkeys.ts";
import { createSessions } from "../src/app-server/sessions.ts";
import type { AppRecords } from "../src/core/app-workspace.ts";
import { asked, chatEvents, didi, said } from "../src/core/chat-testing.ts";
import { NO_PLAN } from "../src/core/chat.ts";
import { createLogger } from "../src/service-kit/logger.ts";
import { startService, type RunningService } from "../src/service-kit/server.ts";

const ORIGIN = "https://app.example.com";
const OWNER = "100000000000000000001";
const DAY = 24 * 60 * 60 * 1000;

const googleKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 });

let now: Date;
let sessions: Map<string, AppSession & { ended: boolean }>;
let records: AppRecords;

const NO_INSIGHTS: AppRecords["insights"] = {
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
};
let logs: string[];
/** What the stand-in for Google changes in its next answer. */
let google: {
  claims?: Record<string, unknown>;
  header?: Record<string, unknown>;
  key?: typeof googleKey;
  tokenStatus?: number;
};
let challenge: string;
let nonce: string;
let service: RunningService;
let address = 0;
const noChat = () => Promise.reject(new Error("not used here"));

const encoded = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const standIn: typeof fetch = async (input, init) => {
  if (input === GOOGLE_KEYS_URL) {
    const jwk = googleKey.publicKey.export({ format: "jwk" });
    return Response.json({ keys: [{ ...jwk, kid: "k1", alg: "RS256" }] });
  }
  expect(input).toBe(GOOGLE_TOKEN_URL);
  const sent = init?.body as URLSearchParams;
  // Google itself refuses a code sent with the wrong verifier.
  const verifier = sent.get("code_verifier") ?? "";
  const proved =
    createHash("sha256").update(verifier).digest("base64url") === challenge;
  const status =
    google.tokenStatus ?? (proved && sent.get("code") === "good" ? 200 : 400);
  if (status !== 200) return new Response("{}", { status });
  const body = [
    encoded({ alg: "RS256", kid: "k1", ...google.header }),
    encoded({
      iss: "https://accounts.google.com",
      aud: "client-1",
      sub: OWNER,
      nonce,
      exp: now.getTime() / 1000 + 3600,
      ...google.claims,
    }),
  ].join(".");
  const key = (google.key ?? googleKey).privateKey;
  const signature = sign("RSA-SHA256", Buffer.from(body), key).toString("base64url");
  return Response.json({ id_token: `${body}.${signature}` });
};

beforeAll(async () => {
  const clock = () => now;
  const store = {
    createSession: async (s: AppSession) =>
      void sessions.set(s.tokenHash, { ...s, ended: false }),
    findSession: async (hash: string) => {
      const found = sessions.get(hash);
      return found === undefined || found.ended ? null : found;
    },
    touchSession: async (hash: string, at: Date) => {
      sessions.get(hash)!.lastUsedAt = at;
    },
    endSession: async (hash: string) => {
      sessions.get(hash)!.ended = true;
    },
    setSessionPasskey: () => Promise.reject(new Error("not used here")),
  };
  const logger = createLogger("app-server", (line) => logs.push(line));
  service = await startService({
    name: "app-server",
    port: 0,
    logger,
    handle: createAppHandler({
      store: {
        readRecords: async () => records,
        changeSetting: noChat,
        useModel: noChat,
        addAnswer: noChat,
        addClosure: noChat,
      },
      sessions: createSessions(store, clock),
      google: createGoogleSignIn({
        clientId: "client-1",
        clientSecret: "not-a-real-secret",
        redirectUri: `${ORIGIN}/api/app/sign-in/google/callback`,
        fetch: standIn,
      }),
      // Passkeys are tested in test/app-passkeys.test.ts.
      passkeys: {} as Passkeys,
      // The chat is tested in test/app-chat.test.ts.
      chat: {
        say: noChat,
        tryAgain: noChat,
        pick: noChat,
        build: noChat,
        startAnyway: noChat,
        createProject: noChat,
        startWaiting: noChat,
        changed: noChat,
      },
      readChat: noChat,
      readDrawingPage: noChat,
      teamGuide: readTeamGuide(),
      ownerAccountId: OWNER,
      origin: ORIGIN,
      answerPage: "https://windmill.example.com/answer",
      now: clock,
      logger,
    }),
  });
});
afterAll(() => service.stop());

beforeEach(() => {
  now = new Date("2026-12-22T15:00:00Z");
  sessions = new Map();
  records = {
    projects: [],
    nodes: [],
    edges: [],
    requests: [],
    runs: [],
    settings: {},
    insights: NO_INSIGHTS,
    chats: [],
    closures: [],
    health: [],
  };
  logs = [];
  google = {};
  address += 1;
});

function call(path: string, init: RequestInit & { cookie?: string } = {}) {
  const { cookie, headers, ...rest } = init;
  return fetch(`http://127.0.0.1:${service.port}/api/app${path}`, {
    redirect: "manual",
    ...rest,
    headers: {
      "cf-connecting-ip": `192.0.2.${address}`,
      ...(cookie === undefined ? {} : { cookie }),
      ...(headers as Record<string, string>),
    },
  });
}

/** The cookies an answer sets, as the browser would send them back. */
const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .filter((line) => !line.includes("Max-Age=0"))
    .map((line) => line.split(";")[0])
    .join("; ");

async function startSignIn(path = "/sign-in/google") {
  const response = await call(path);
  const url = new URL(response.headers.get("location") ?? "");
  challenge = url.searchParams.get("code_challenge") ?? "";
  nonce = url.searchParams.get("nonce") ?? "";
  return { response, url, cookie: cookiesOf(response) };
}

async function finishSignIn(over: { code?: string; state?: string } = {}) {
  const { url, cookie } = await startSignIn();
  const query = new URLSearchParams({
    code: "good",
    state: url.searchParams.get("state") ?? "",
    ...over,
  });
  return call(`/sign-in/google/callback?${query}`, { cookie });
}

// The Android app's secret and the hash of it that it sends first.
const VERIFIER = "v".repeat(43);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

/** Signs in as the Android app does and returns the page that goes back to it. */
async function finishAndroidSignIn(answer: Record<string, string> = { code: "good" }) {
  const { url, cookie } = await startSignIn(`/sign-in/android?challenge=${CHALLENGE}`);
  const state = url.searchParams.get("state") ?? "";
  const query = new URLSearchParams({ ...answer, state });
  return call(`/sign-in/google/callback?${query}`, { cookie });
}
const codeIn = (page: string) => /signed-in\?code=([\w-]+)"/.exec(page)?.[1] ?? "";
const trade = (body: unknown) =>
  call("/sign-in/android/session", { method: "POST", body: JSON.stringify(body) });
const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });

async function signedInCookie() {
  return cookiesOf(await finishSignIn());
}

describe("signing in with Google", () => {
  it("asks Google for the account id only, with PKCE", async () => {
    const { response, url } = await startSignIn();
    expect(response.status).toBe(302);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("scope")).toBe("openid");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${ORIGIN}/api/app/sign-in/google/callback`,
    );
  });

  it("lets Didi in and goes back to the app", async () => {
    const response = await finishSignIn();
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/`);
    const cookie = response.headers
      .getSetCookie()
      .find((line) => line.startsWith("__Host-foreman="));
    for (const part of ["Path=/", "HttpOnly", "Secure", "SameSite=Lax"])
      expect(cookie).toContain(part);
    const session = await call("/session", { cookie: cookiesOf(response) });
    expect(await session.json()).toEqual({ signedIn: true });
  });

  it("refuses another account, and shows that person only their own id", async () => {
    google.claims = { sub: "200000000000000000002" };
    const response = await finishSignIn();
    expect(response.status).toBe(403);
    const text = await response.text();
    expect(text).toContain("200000000000000000002");
    expect(text).not.toContain(OWNER);
    expect(sessions.size).toBe(0);
  });

  it.each([
    ["another issuer", { claims: { iss: "https://example.com" } }],
    ["another app", { claims: { aud: "client-2" } }],
    ["an expired token", { claims: { exp: 1_700_000_000 } }],
    ["another sign-in's nonce", { claims: { nonce: "old" } }],
    ["no account", { claims: { sub: "" } }],
    ["a token signed by someone else", { key: otherKey }],
    ["a key Google does not list", { header: { kid: "k2" } }],
    ["an unsigned token", { header: { alg: "none" } }],
    ["a refused code", { tokenStatus: 400 }],
  ])("starts no session for %s", async (_name, answer) => {
    google = answer;
    const response = await finishSignIn();
    expect(response.status).toBe(502);
    expect(sessions.size).toBe(0);
  });

  it("refuses an answer to a sign-in this browser did not start", async () => {
    expect((await finishSignIn({ state: "forged" })).status).toBe(400);
    expect((await call("/sign-in/google/callback?code=good&state=")).status).toBe(400);
    expect(sessions.size).toBe(0);
  });

  it("goes back to the app when Didi leaves Google's page", async () => {
    const { url, cookie } = await startSignIn();
    const state = url.searchParams.get("state");
    const response = await call(
      `/sign-in/google/callback?error=access_denied&state=${state}`,
      { cookie },
    );
    expect(response.headers.get("location")).toBe(`${ORIGIN}/`);
    expect(sessions.size).toBe(0);
  });

  it("limits the tries of one address and lets another one on", async () => {
    for (let i = 0; i < SIGN_INS_PER_MINUTE; i++)
      expect((await call("/sign-in/google")).status).toBe(302);
    expect((await call("/sign-in/google")).status).toBe(429);
    const other = { "cf-connecting-ip": "198.51.100.1" };
    expect((await call("/sign-in/google", { headers: other })).status).toBe(302);
    now = new Date(now.getTime() + 60_000);
    expect((await call("/sign-in/google")).status).toBe(302);
  });

  it("logs no code, token, cookie or account id", async () => {
    const response = await finishSignIn();
    google.claims = { sub: "200000000000000000002" };
    await finishSignIn();
    google = { tokenStatus: 500 };
    await finishSignIn();
    const all = logs.join("\n");
    const token = cookiesOf(response).split("=")[1] ?? "";
    expect(token.length).toBeGreaterThan(40);
    for (const secret of ["good", token, OWNER, "200000000000000000002", nonce])
      expect(all).not.toContain(secret);
    expect(logs).toHaveLength(3);
  });
});

describe("signing in from the Android app (D-589)", () => {
  it("gives the app a session of its own, and the browser none", async () => {
    const page = await finishAndroidSignIn();
    expect(page.status).toBe(200);
    expect(cookiesOf(page)).toBe("");
    expect(sessions.size).toBe(0);
    const code = codeIn(await page.text());
    const answer = await trade({ code, verifier: VERIFIER });
    expect(answer.status).toBe(200);
    const { token } = (await answer.json()) as { token: string };
    expect((await call("/workspace", bearer(token))).status).toBe(200);
    expect(await (await call("/session", bearer(token))).json()).toEqual({
      signedIn: true,
    });
    const out = await call("/sign-out", { method: "POST", ...bearer(token) });
    expect(out.status).toBe(204);
    expect((await call("/workspace", bearer(token))).status).toBe(401);
    for (const secret of [code, token, VERIFIER])
      expect(logs.join("\n")).not.toContain(secret);
  });

  it("takes a code once", async () => {
    const code = codeIn(await (await finishAndroidSignIn()).text());
    expect((await trade({ code, verifier: VERIFIER })).status).toBe(200);
    expect((await trade({ code, verifier: VERIFIER })).status).toBe(400);
    expect(sessions.size).toBe(1);
  });

  it("refuses a code after a minute", async () => {
    const code = codeIn(await (await finishAndroidSignIn()).text());
    now = new Date(now.getTime() + 60_000);
    const answer = await trade({ code, verifier: VERIFIER });
    expect(answer.status).toBe(400);
    expect(await answer.json()).toEqual({ error: "expired" });
  });

  it("is useless to another app that caught the link, and then to everyone", async () => {
    const code = codeIn(await (await finishAndroidSignIn()).text());
    expect((await trade({ code, verifier: "x".repeat(43) })).status).toBe(400);
    expect((await trade({ code, verifier: VERIFIER })).status).toBe(400);
    expect(sessions.size).toBe(0);
  });

  it.each([
    null,
    "text",
    {},
    { code: "made-up", verifier: VERIFIER },
    "x".repeat(3000),
  ])("starts no session for a wrong body", async (body) => {
    expect((await trade(body)).status).toBe(400);
    expect(sessions.size).toBe(0);
  });

  it("always shows Google's account page, so no other app can sign in unseen", async () => {
    const android = await startSignIn(`/sign-in/android?challenge=${CHALLENGE}`);
    expect(android.url.searchParams.get("prompt")).toBe("select_account");
    expect((await startSignIn()).url.searchParams.has("prompt")).toBe(false);
  });

  it.each(["", "?challenge=short", "?challenge=%22%3E%3Cscript%3E"])(
    "needs a well-formed challenge (%s)",
    async (query) => {
      const response = await call(`/sign-in/android${query}`);
      expect(response.status).toBe(400);
      expect(response.headers.getSetCookie()).toEqual([]);
    },
  );

  it("refuses another Google account", async () => {
    google.claims = { sub: "200000000000000000002" };
    const response = await finishAndroidSignIn();
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain(ANDROID_RETURN);
  });

  it("goes back to the app with no code when Didi leaves Google's page", async () => {
    const page = await (await finishAndroidSignIn({ error: "access_denied" })).text();
    expect(page).toContain(`href="${ANDROID_RETURN}"`);
  });
});

describe("a session", () => {
  it.each([undefined, "__Host-foreman=", "__Host-foreman=made-up"])(
    "is needed for any data (cookie: %s)",
    async (cookie) => {
      const response = await call("/workspace", { cookie });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "not signed in" });
    },
  );

  it("is stored only as a hash", async () => {
    const cookie = await signedInCookie();
    const token = cookie.split("=")[1] ?? "";
    expect([...sessions.keys()]).toEqual([
      createHash("sha256").update(token).digest("hex"),
    ]);
  });

  it("ends after 30 days without use", async () => {
    const cookie = await signedInCookie();
    now = new Date(now.getTime() + 29 * DAY);
    expect((await call("/workspace", { cookie })).status).toBe(200);
    now = new Date(now.getTime() + 29 * DAY);
    expect((await call("/workspace", { cookie })).status).toBe(200);
    now = new Date(now.getTime() + 30 * DAY);
    expect((await call("/workspace", { cookie })).status).toBe(401);
  });

  it("ends after 90 days however much it is used", async () => {
    const cookie = await signedInCookie();
    for (let day = 0; day < 89; day++) {
      now = new Date(now.getTime() + DAY);
      expect((await call("/workspace", { cookie })).status).toBe(200);
    }
    now = new Date(now.getTime() + DAY);
    expect((await call("/workspace", { cookie })).status).toBe(401);
  });

  it("ends at once on sign-out, also for a copied cookie", async () => {
    const cookie = await signedInCookie();
    const response = await call("/sign-out", {
      method: "POST",
      cookie,
      headers: { origin: ORIGIN },
    });
    expect(response.status).toBe(204);
    expect((await call("/workspace", { cookie })).status).toBe(401);
  });

  it.each([undefined, "https://evil.example"])(
    "cannot be ended from another site (origin: %s)",
    async (origin) => {
      const cookie = await signedInCookie();
      const headers: Record<string, string> = origin === undefined ? {} : { origin };
      const response = await call("/sign-out", { method: "POST", cookie, headers });
      expect(response.status).toBe(403);
      expect((await call("/workspace", { cookie })).status).toBe(200);
    },
  );
});

describe("the workspace", () => {
  it("answers what the app shows, and nothing while it has not changed", async () => {
    const cookie = await signedInCookie();
    const first = await call("/workspace", { cookie });
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(await first.json()).toMatchObject({
      today: "2026-12-22",
      works: [],
      answerPage: "https://windmill.example.com/answer",
    });
    const tag = first.headers.get("etag") ?? "";
    const again = (value: string) =>
      call("/workspace", { cookie, headers: { "if-none-match": value } });
    expect((await again(tag)).status).toBe(304);
    // As Cloudflare rewrites it when it compresses the answer.
    expect((await again(`W/${tag}`)).status).toBe(304);
    records.settings = { kill_switch: true };
    expect((await again(tag)).status).toBe(200);
  });

  // The Flutter app's client is tested against a copy of this file (ADR 0127), so a change to the
  // answer shows here first. Copy the new file to foreman-app in the same piece of work.
  it("matches the example answer that the app is tested with", async () => {
    const made = (id: string, over: Partial<AppRecords["nodes"][number]>) => ({
      id,
      projectId: "p1",
      type: "work_item" as const,
      track: "code" as const,
      state: "ready_for_dev",
      title: `Item ${id}`,
      createdAt: new Date("2026-12-20T12:00:00Z"),
      escalatedFrom: null,
      ...over,
    });
    const split = (fromNode: string, toNode: string) => ({
      fromNode,
      toNode,
      type: "split_into" as const,
    });
    const idea = { type: "idea" as const, track: null, state: "handed_off" };
    records = {
      closures: [],
      health: [
        {
          projectId: "p1",
          mainPasses: true,
          pullRequests: [
            {
              number: 35,
              title: "Bump the npm-minor group with 4 updates",
              isUpdate: true,
              openedAt: "2026-12-20T15:43:11.000Z",
              passes: false,
            },
            {
              number: 36,
              title: "Bump the actions-patch group with 2 updates",
              isUpdate: true,
              openedAt: "2026-12-21T15:43:11.000Z",
              passes: true,
            },
          ],
          securityHoles: 0,
          codeFindings: null,
          readAt: now,
        },
      ],
      chats: [
        {
          id: "main",
          projectId: null,
          title: "Foreman",
          createdAt: now,
          events: chatEvents(didi("Can my notes work offline?"), {
            ...said("product", 1, "I opened a thread for it."),
            card: { kind: "work", workId: "thread-1" },
          }),
          plan: NO_PLAN,
          planVersion: 0,
          costUsd: 0.01,
          build: null,
          projectTaps: [],
        },
        {
          id: "thread-1",
          projectId: "p1",
          title: "Notes that work offline",
          createdAt: now,
          events: chatEvents(
            didi("Can my notes work offline?"),
            said("product", 1, "Good idea. I am asking the Developer."),
            asked("developer", "product", 1),
            said("developer", 3, "It needs a copy of the notes on the phone."),
            {
              ...said("product", 4, "Read only, or write too?"),
              choices: { options: ["Read only", "Write too"], recommended: 0 },
            },
          ),
          plan: {
            settled: [{ persona: "product", text: "Notes open without a network" }],
            draft: {
              title: "Notes that work offline",
              plan: "Keep a copy of the notes on the phone.",
              productDirection: "Notes are there when Didi needs them.",
              changesUi: false,
              waitsOn: ["search"],
            },
            ready: false,
          },
          planVersion: 2,
          costUsd: 0.12,
          build: null,
          projectTaps: [],
        },
      ],
      projects: [
        {
          id: "p1",
          slug: "notes",
          name: "Notes",
          deployTarget: "cloudflare",
          objectStorage: true,
        },
        {
          id: "p2",
          slug: "clock",
          name: "Clock",
          deployTarget: "cloudflare",
          objectStorage: false,
        },
      ],
      nodes: [
        made("summary", { ...idea, title: "Weekly summary" }),
        made("design", {
          track: "design",
          state: "waiting_for_didi",
          title: "Design the summary",
        }),
        made("build", { title: "Build the summary" }),
        made("search", { ...idea, title: "Search in the notes" }),
        made("find", { state: "in_development", title: "Build the search" }),
        made("export", { ...idea, state: "council_planning", title: "Export a note" }),
        made("login", { ...idea, title: "Sign in" }),
        made("form", { state: "done", title: "Build the sign-in form" }),
      ],
      edges: [
        split("summary", "design"),
        split("summary", "build"),
        { fromNode: "design", toNode: "build", type: "design_for" },
        split("search", "find"),
        split("login", "form"),
      ],
      requests: [
        {
          id: "r1",
          projectId: "p1",
          nodeId: "design",
          kind: "visual_approval",
          topicKey: "visual-approval:design",
          payload: {
            question:
              "Which design do you want? See https://github.com/example/notes/actions/runs/1",
            options: ["cards", "rows"],
          },
          answered: false,
          createdAt: new Date("2026-12-21T12:00:00Z"),
        },
        // About no item, and stored without a question of its own.
        {
          id: "r2",
          projectId: "p2",
          nodeId: null,
          kind: "escalation",
          topicKey: "decision-reversed:d1",
          payload: { councilNote: "The Scanner no longer finds this." },
          answered: true,
          createdAt: new Date("2026-12-22T12:00:00Z"),
        },
      ],
      runs: [
        {
          nodeId: "find",
          bot: "developer",
          firstStartedAt: new Date("2026-12-22T14:00:00Z"),
          active: true,
        },
      ],
      settings: { kill_switch: false, dry_run: false, failure_threshold: 3 },
      insights: {
        costs: [
          { day: "2026-12-21", projectId: "p1", bot: "designer", usd: 0.42 },
          { day: "2026-12-22", projectId: "p1", bot: "developer", usd: 0.2154 },
          { day: "2026-12-22", projectId: "p2", bot: "council", usd: 0.03 },
        ],
        reports: [
          {
            madeAt: new Date("2026-12-22T11:00:00Z"),
            movedForward: 2,
            waitingForDidi: 1,
            blockingForDidi: 1,
            longestWaitMinutes: 2940,
            spentUsd: 0.42,
            scans: 2,
            scansFailed: 0,
            scanFindings: 3,
            scanNewIdeas: 1,
          },
          {
            madeAt: new Date("2026-12-21T11:00:00Z"),
            movedForward: 0,
            waitingForDidi: 1,
            blockingForDidi: null,
            longestWaitMinutes: null,
            spentUsd: 0,
            scans: 0,
            scansFailed: 0,
            scanFindings: 0,
            scanNewIdeas: 0,
          },
        ],
        usage: {
          counted: [
            {
              day: "2026-12-22",
              model: "maker/model-1",
              projectId: "p1",
              isModelTest: false,
              usd: 0.42,
              requests: 12,
              inputTokens: 900,
              cachedTokens: 800,
              outputTokens: 40,
            },
          ],
          hostingBills: [
            {
              month: "2026-12",
              usd: 42.5,
              taxUsd: 4.89,
              billedThrough: new Date("2026-12-22T06:42:11Z"),
            },
          ],
          serverUse: [
            {
              server: "platform",
              steps: [
                { at: "2026-12-22T05:00:00.000Z", memoryGb: 1.61, idle: 0.9 },
                { at: "2026-12-22T08:00:00.000Z", memoryGb: 1.93, idle: 0.92 },
              ],
            },
            {
              server: "agents",
              steps: [{ at: "2026-12-22T05:00:00.000Z", memoryGb: 1.22, idle: 0.93 }],
            },
          ],
          deepInfraDays: [
            {
              day: "2026-12-21",
              models: [
                {
                  model: "maker/model-2",
                  usd: 1.05,
                  requests: 608,
                  inputTokens: 5000,
                  cachedTokens: 3000,
                  outputTokens: 700,
                },
              ],
            },
          ],
        },
        team: {
          reviews: [
            { day: "2026-12-15", passed: 1, sentBack: 2 },
            { day: "2026-12-21", passed: 3, sentBack: 1 },
          ],
          runs: [
            {
              bot: "developer",
              model: "maker/model-1",
              finished: 5,
              ended: 8,
              usd: 0.6,
            },
            { bot: "qa", model: "maker/model-2", finished: 7, ended: 7, usd: 0.3 },
          ],
          modelTest: [{ model: "maker/model-2", correct: 11, total: 12, usd: 0.02 }],
          modelTestWeeks: [
            {
              week: "2026-12-06",
              results: [
                {
                  job: "qa",
                  model: "anthropic-model",
                  baseline: true,
                  correct: 7,
                  total: 7,
                  usd: 0.9,
                },
              ],
            },
            {
              week: "2026-12-20",
              results: [
                {
                  job: "qa",
                  model: "maker/model-2",
                  baseline: false,
                  correct: 11,
                  total: 12,
                  usd: 0.02,
                },
              ],
            },
          ],
          modelsInUse: [{ job: "qa", model: "maker/model-1" }],
          modelChoices: [
            { job: "qa", model: "maker/model-1" },
            { job: "qa", model: "maker/model-2" },
          ],
        },
        latest: {
          runs: [
            {
              id: "run-2",
              bot: "developer",
              model: "maker/model-1",
              startedAt: new Date("2026-12-22T14:00:00Z"),
              endedAt: null,
              outcome: null,
              turns: null,
              minutes: null,
              costUsd: null,
              title: "Build the search",
              project: "notes",
            },
            {
              id: "run-1",
              bot: "developer",
              model: "maker/model-1",
              startedAt: new Date("2026-12-22T13:00:00Z"),
              endedAt: new Date("2026-12-22T13:12:00Z"),
              outcome: "budget_exceeded",
              turns: 100,
              minutes: 12,
              costUsd: 0.2154,
              title: "Build the search",
              project: "notes",
            },
          ],
          moves: [
            {
              id: "move-1",
              title: "Build the search",
              project: "notes",
              fromState: "ready_for_dev",
              toState: "in_development",
              mode: "applied",
              at: new Date("2026-12-22T13:00:00Z"),
            },
          ],
          deliveries: [
            {
              id: "delivery-1",
              eventType: "pull_request",
              repository: "example/notes",
              outcome: "ignored",
              reason: "not a merge",
              at: new Date("2026-12-22T12:30:00Z"),
            },
          ],
          scans: [
            {
              id: "scan-1",
              project: "notes",
              outcome: "scanned",
              commitSha: "c".repeat(40),
              at: new Date("2026-12-22T10:00:00Z"),
            },
          ],
        },
      },
    };
    const answer = await call("/workspace", { cookie: await signedInCookie() });
    await expect(
      await format(JSON.stringify(await answer.json(), null, 2), { parser: "json" }),
    ).toMatchFileSnapshot("fixtures/app-workspace-example.json");
  });

  it("logs an item it cannot show once, not at every ask", async () => {
    const cookie = await signedInCookie();
    records.nodes = [
      {
        id: "n1",
        projectId: "p1",
        type: "work_item",
        track: "code",
        state: "a_new_state",
        title: "A private title",
        createdAt: now,
        escalatedFrom: null,
      },
    ];
    logs = [];
    await call("/workspace", { cookie });
    await call("/workspace", { cookie });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("a_new_state");
    expect(logs[0]).not.toContain("A private title");
  });

  it("answers no other path or method", async () => {
    const cookie = await signedInCookie();
    expect((await call("/settings", { cookie })).status).toBe(404);
    const post = await call("/workspace", {
      method: "POST",
      cookie,
      headers: { origin: ORIGIN },
    });
    expect(post.status).toBe(404);
  });
});

describe("the team guide (ADR 0137)", () => {
  it("shows Didi the team, and nobody else", async () => {
    expect((await call("/team-guide")).status).toBe(401);
    const response = await call("/team-guide", { cookie: await signedInCookie() });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(readTeamGuide());
  });
});

// Seam: passkeys for the app over real HTTP, in process (ADR 0126 slice 3c), with a store in memory
// and a stand-in for the phone's passkey (./passkey-device.ts). What is covered: only a device
// registered just after a Google sign-in gets in, each check refuses on its own, removing a passkey
// signs its device out, and nothing secret is logged. The Google sign-in and the sessions' ages are
// in test/app-server.test.ts, the role's rights in test/db/app-store.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { readTeamGuide } from "../src/adapters/contracts-file/team-guide.ts";
import type {
  AppPasskey,
  AppSession,
} from "../src/adapters/store-postgres/app-store.ts";
import { createAppHandler, REGISTER_WITHIN_MS } from "../src/app-server/handler.ts";
import {
  androidOrigin,
  createPasskeys,
  type PasskeyStore,
} from "../src/app-server/passkeys.ts";
import { createSessions, type SessionStore } from "../src/app-server/sessions.ts";
import { createLogger } from "../src/service-kit/logger.ts";
import { startService, type RunningService } from "../src/service-kit/server.ts";
import { createDevice, type Circumstances } from "./passkey-device.ts";

const ORIGIN = "https://app.example.com";
const WEB = { origin: ORIGIN, rpId: "app.example.com" };
const ANDROID = {
  origin: androidOrigin(Array.from({ length: 32 }, () => "AB").join(":")),
  rpId: "app.example.com",
};

let now: Date;
let sessionRows: Map<string, AppSession & { ended: boolean }>;
let passkeyRows: Map<string, AppPasskey & { removed: boolean }>;
let logs: string[];
let service: RunningService;
let address = 0;
const clock = () => now;

const store: SessionStore & PasskeyStore = {
  createSession: async (row) =>
    void sessionRows.set(row.tokenHash, { ...row, ended: false }),
  findSession: async (hash) => {
    const found = sessionRows.get(hash);
    return found === undefined || found.ended ? null : found;
  },
  touchSession: async () => undefined,
  endSession: async (hash) => void (sessionRows.get(hash)!.ended = true),
  setSessionPasskey: async (hash, id) => void (sessionRows.get(hash)!.passkeyId = id),
  addPasskey: async (row) =>
    void passkeyRows.set(row.id, { ...row, lastUsedAt: null, removed: false }),
  findPasskey: async (id) => {
    const found = passkeyRows.get(id);
    return found === undefined || found.removed ? null : found;
  },
  listPasskeys: async () => [...passkeyRows.values()].filter(({ removed }) => !removed),
  usePasskey: async (id, counter, lastUsedAt) =>
    void Object.assign(passkeyRows.get(id)!, { counter, lastUsedAt }),
  removePasskey: async (id) => {
    const found = passkeyRows.get(id);
    if (found !== undefined) found.removed = true;
    for (const row of sessionRows.values()) if (row.passkeyId === id) row.ended = true;
  },
};
const sessions = createSessions(store, clock);
const noChat = () => Promise.reject(new Error("not used here"));

beforeAll(async () => {
  const logger = createLogger("app-server", (line) => logs.push(line));
  service = await startService({
    name: "app-server",
    port: 0,
    logger,
    handle: createAppHandler({
      store: {
        readRecords: () => Promise.reject(new Error("not read here")),
        changeSetting: noChat,
        useModel: noChat,
        addAnswer: noChat,
        addClosure: noChat,
      },
      sessions,
      google: {
        authorizeUrl: () => "https://google.example.com",
        accountId: () => Promise.reject(new Error("not used here")),
      },
      passkeys: createPasskeys({
        store,
        origin: ORIGIN,
        androidOrigin: ANDROID.origin,
        now: clock,
      }),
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
      ownerAccountId: "1",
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
  sessionRows = new Map();
  passkeyRows = new Map();
  logs = [];
  address += 1;
});

/** A call from the web app, or from the Android app when `bearer` or `origin: null` is given. */
async function call(
  method: "GET" | "POST",
  path: string,
  {
    cookie,
    bearer,
    origin = ORIGIN,
    body,
  }: { cookie?: string; bearer?: string; origin?: string | null; body?: unknown } = {},
) {
  const response = await fetch(`http://127.0.0.1:${service.port}/api/app${path}`, {
    method,
    headers: {
      "cf-connecting-ip": `10.1.0.${address}`,
      ...(origin === null ? {} : { origin }),
      ...(cookie === undefined ? {} : { cookie }),
      ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    cookie: response.headers.get("set-cookie")?.split(";")[0],
    json: (text === "" ? null : JSON.parse(text)) as Record<string, unknown> | null,
  };
}
const googleSession = async () => `__Host-foreman=${await sessions.start()}`;
const isSignedIn = async (as: { cookie?: string; bearer?: string }) =>
  (await call("GET", "/session", as)).json?.signedIn;

async function challengeOf(path: string, as: { cookie?: string } = {}) {
  const { status, json } = await call("POST", path, as);
  expect(status).toBe(200);
  return String(json?.challenge);
}

type Device = ReturnType<typeof createDevice>;
async function register(
  device: Device,
  cookie: string,
  over: Partial<Circumstances> = {},
  name: unknown = "My phone",
) {
  const challenge = await challengeOf("/passkeys/options", { cookie });
  const answer = device.register(challenge, { ...WEB, ...over });
  return call("POST", "/passkeys", { cookie, body: { answer, name } });
}
async function signIn(device: Device, over: Partial<Circumstances> = {}) {
  const challenge = await challengeOf("/sign-in/passkey/options");
  const answer = device.signIn(challenge, { ...WEB, ...over });
  return call("POST", "/sign-in/passkey", { body: { answer } });
}

describe("registering a passkey", () => {
  it("works right after a Google sign-in, and that device then signs in with it alone", async () => {
    const device = createDevice();
    const added = await register(device, await googleSession());
    expect(added).toMatchObject({ status: 201, json: { id: device.id } });

    now = new Date("2027-06-01T15:00:00Z");
    const { status, cookie } = await signIn(device);
    expect(status).toBe(204);
    expect(await isSignedIn({ cookie })).toBe(true);
    const { json } = await call("GET", "/passkeys", { cookie });
    expect(json).toEqual({
      passkeys: [
        {
          id: device.id,
          name: "My phone",
          createdAt: "2026-12-22T15:00:00.000Z",
          lastUsedAt: "2027-06-01T15:00:00.000Z",
        },
      ],
    });
  });

  it("asks for Didi's screen lock and names no one", async () => {
    const cookie = await googleSession();
    const { json } = await call("POST", "/passkeys/options", { cookie });
    expect(json).toMatchObject({
      rp: { name: "Foreman", id: "app.example.com" },
      user: { name: "Foreman" },
      attestation: "none",
      authenticatorSelection: {
        residentKey: "required",
        userVerification: "required",
      },
    });
  });

  it("does not offer a device that already has one", async () => {
    const device = createDevice();
    const cookie = await googleSession();
    await register(device, cookie);
    const { json } = await call("POST", "/passkeys/options", { cookie });
    expect(json?.excludeCredentials).toMatchObject([{ id: device.id }]);
  });

  it("needs a Google sign-in from the last ten minutes", async () => {
    const refused = { status: 403, json: { error: "sign in with Google again" } };
    const cookie = await googleSession();
    const challenge = await challengeOf("/passkeys/options", { cookie });
    now = new Date(now.getTime() + REGISTER_WITHIN_MS);
    expect(await call("POST", "/passkeys/options", { cookie })).toMatchObject(refused);
    const answer = createDevice().register(challenge, WEB);
    expect(await call("POST", "/passkeys", { cookie, body: { answer } })).toMatchObject(
      refused,
    );

    const device = createDevice();
    await register(device, await googleSession());
    const withPasskey = (await signIn(device)).cookie;
    expect(
      await call("POST", "/passkeys/options", { cookie: withPasskey }),
    ).toMatchObject(refused);
  });

  it.each([
    ["another site", { origin: "https://evil.example.com" }],
    ["another address's passkey", { rpId: "evil.example.com" }],
    ["no screen lock", { verified: false }],
  ])("refuses %s", async (_what, over) => {
    const added = await register(createDevice(), await googleSession(), over);
    expect(added).toMatchObject({ status: 400, json: { error: "not accepted" } });
    expect(passkeyRows.size).toBe(0);
  });

  it.each([
    ["  Tablet  ", "Tablet"],
    ["", "Unnamed device"],
    [7, "Unnamed device"],
    ["n".repeat(200), "n".repeat(60)],
  ])("keeps a short name: %o", async (given, kept) => {
    const device = createDevice();
    await register(device, await googleSession(), {}, given);
    expect(passkeyRows.get(device.id)?.name).toBe(kept);
  });
});

describe("signing in with a passkey", () => {
  let device: Device;
  beforeEach(async () => {
    device = createDevice();
    await register(device, await googleSession());
  });

  it("gives the Android app a session of its own and no cookie", async () => {
    const options = await call("POST", "/sign-in/passkey/options", { origin: null });
    const answer = device.signIn(String(options.json?.challenge), ANDROID);
    const { status, cookie, json } = await call("POST", "/sign-in/passkey", {
      origin: null,
      body: { answer },
    });
    expect(status).toBe(200);
    expect(cookie).toBeUndefined();
    expect(await isSignedIn({ bearer: String(json?.token) })).toBe(true);
  });

  it.each([
    ["another site", { origin: "https://evil.example.com" }],
    ["another app", { origin: androidOrigin("CD:".repeat(31) + "CD") }],
    ["another address's passkey", { rpId: "evil.example.com" }],
    ["no screen lock", { verified: false }],
    ["a count that went back, as a copied passkey's would", { counter: 1 }],
  ])("refuses %s", async (_what, over) => {
    expect(await signIn(device, over)).toMatchObject({
      status: 400,
      cookie: undefined,
      json: { error: "not accepted" },
    });
  });

  it("refuses a device that was never registered, and one that signs for another", async () => {
    const stranger = createDevice();
    expect((await signIn(stranger)).status).toBe(400);
    const challenge = await challengeOf("/sign-in/passkey/options");
    const answer = {
      ...stranger.signIn(challenge, WEB),
      id: device.id,
      rawId: device.id,
    };
    expect((await call("POST", "/sign-in/passkey", { body: { answer } })).status).toBe(
      400,
    );
  });

  it("uses a challenge once, for five minutes, and only for signing in", async () => {
    const send = (challenge: string) =>
      call("POST", "/sign-in/passkey", {
        body: { answer: device.signIn(challenge, WEB) },
      });
    const challenge = await challengeOf("/sign-in/passkey/options");
    expect((await send(challenge)).status).toBe(204);
    expect((await send(challenge)).status).toBe(400);

    const cookie = await googleSession();
    expect(
      (await send(await challengeOf("/passkeys/options", { cookie }))).status,
    ).toBe(400);
    const late = await challengeOf("/sign-in/passkey/options");
    now = new Date(now.getTime() + 5 * 60_000);
    expect((await send(late)).status).toBe(400);
  });

  it.each([[undefined], ["text"], [{}], [{ id: 5 }]])(
    "refuses an answer it cannot read: %o",
    async (answer) => {
      expect(
        (await call("POST", "/sign-in/passkey", { body: { answer } })).status,
      ).toBe(400);
    },
  );
});

describe("removing a passkey", () => {
  it("signs out the lost device at once and leaves the others", async () => {
    const [lost, kept] = [createDevice(), createDevice()];
    const lostGoogle = await googleSession();
    await register(lost, lostGoogle);
    await register(kept, await googleSession());
    const lostPasskey = (await signIn(lost)).cookie;
    const cookie = (await signIn(kept)).cookie;

    const removed = await call("POST", "/passkeys/remove", {
      cookie,
      body: { id: lost.id },
    });
    expect(removed.status).toBe(204);
    expect(await isSignedIn({ cookie: lostPasskey })).toBe(false);
    expect(await isSignedIn({ cookie: lostGoogle })).toBe(false);
    expect((await signIn(lost)).status).toBe(400);
    expect(await isSignedIn({ cookie })).toBe(true);
    expect((await signIn(kept)).status).toBe(204);
  });
});

describe("the passkey routes", () => {
  it.each([
    ["GET", "/passkeys"],
    ["POST", "/passkeys/options"],
    ["POST", "/passkeys"],
    ["POST", "/passkeys/remove"],
  ] as const)("need a session: %s %s", async (method, path) => {
    expect((await call(method, path)).status).toBe(401);
  });

  it("refuse a change that another site sends with Didi's cookie", async () => {
    const cookie = await googleSession();
    for (const path of ["/passkeys", "/passkeys/options", "/passkeys/remove"])
      expect(
        (await call("POST", path, { cookie, origin: "https://evil.example.com" }))
          .status,
      ).toBe(403);
  });

  it("log what happened and nothing that signs in", async () => {
    const device = createDevice();
    await register(device, await googleSession());
    await signIn(device);
    await signIn(createDevice());
    const text = logs.join("\n");
    expect(text).toContain("passkey added");
    expect(text).toContain("passkey refused");
    expect(text).not.toContain(device.id);
    for (const hash of sessionRows.keys()) expect(text).not.toContain(hash);
  });
});

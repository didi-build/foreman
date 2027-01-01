// The app service's routes (ADR 0126), all under /api/app on the app's own address. A request with
// no valid session gets no data. The web app's session is a cookie; the Android app sends its own in
// the Authorization header (D-589). Nothing here logs a cookie, a code, a token or an account id.
import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { AppStore } from "../adapters/store-postgres/app-store.ts";
import { appMessages, NEWEST_MESSAGES, type ChatRecord } from "../core/app-chats.ts";
import { readAppAnswer } from "../core/app-answers.ts";
import { readClosureChange } from "../core/closures.ts";
import { modelChange } from "../core/app-models.ts";
import { settingChange } from "../core/app-settings.ts";
import { appWorkspace } from "../core/app-workspace.ts";
import { UUID } from "../core/plans.ts";
import { drawingFrame, isDrawing } from "../core/drawings.ts";
import type { TeamGuide } from "../core/team-guide.ts";
import type { Logger } from "../service-kit/logger.ts";
import {
  pathOnly,
  queryOf,
  sendJson,
  type RequestHandler,
} from "../service-kit/server.ts";
import { challengeOf, createAppCodes, isChallenge } from "./app-codes.ts";
import type { Chat } from "./chat.ts";
import { GoogleSignInError, type GoogleSignIn } from "./google.ts";
import {
  cookieOf,
  readFields,
  redirect,
  sendNothing,
  sendText,
  setCookie,
  type Route,
} from "./http.ts";
import { PasskeyError, type Passkeys } from "./passkeys.ts";
import { randomToken, SESSION_MAX_MS, type Sessions } from "./sessions.ts";

export const GOOGLE_CALLBACK_PATH = "/api/app/sign-in/google/callback";
const ANDROID_SESSION = "POST /api/app/sign-in/android/session";
const PASSKEY_SIGN_IN = "POST /api/app/sign-in/passkey";
const PASSKEY_SIGN_IN_OPTIONS = "POST /api/app/sign-in/passkey/options";

/** Every route. The tunnel lets exactly these paths through (infra/kubernetes/platform.ts). */
export const APP_ROUTES = [
  "GET /api/app/session",
  "GET /api/app/sign-in/google",
  "GET /api/app/sign-in/android",
  `GET ${GOOGLE_CALLBACK_PATH}`,
  ANDROID_SESSION,
  PASSKEY_SIGN_IN_OPTIONS,
  PASSKEY_SIGN_IN,
  "POST /api/app/sign-out",
  "GET /api/app/passkeys",
  "POST /api/app/passkeys/options",
  "POST /api/app/passkeys",
  "POST /api/app/passkeys/remove",
  "GET /api/app/workspace",
  "GET /api/app/team-guide",
  "GET /api/app/messages",
  "POST /api/app/messages",
  "POST /api/app/messages/try-again",
  "GET /api/app/drawings",
  "POST /api/app/drawings/pick",
  "POST /api/app/works/build",
  "POST /api/app/works/start-anyway",
  "POST /api/app/projects/create",
  "POST /api/app/requests/answer",
  "POST /api/app/closures",
  "POST /api/app/settings",
  "POST /api/app/models",
] as const;
type AppRoute = (typeof APP_ROUTES)[number];

/**
 * Changes that carry their own proof, since the Android app sends no `Origin` before it has a
 * session: a code with its secret, or a passkey's signature, which names where it was made.
 */
const PROVES_ITSELF: readonly AppRoute[] = [
  ANDROID_SESSION,
  PASSKEY_SIGN_IN_OPTIONS,
  PASSKEY_SIGN_IN,
];

const isRoute = (name: string): name is AppRoute =>
  (APP_ROUTES as readonly string[]).includes(name);

const SESSION_COOKIE = "__Host-foreman";
/**
 * Holds the state, the nonce and the PKCE verifier while Didi is at Google, and the Android app's
 * own challenge when the sign-in started there.
 */
const SIGN_IN_COOKIE = "__Host-foreman-sign-in";
const SIGN_IN_SECONDS = 10 * 60;

/** The link that opens the Android app. Its manifest names the same scheme. */
export const ANDROID_RETURN = "build.didi.foreman:/signed-in";

/** A passkey can be registered this long after a Google sign-in, so an old session cannot add one. */
export const REGISTER_WITHIN_MS = 10 * 60_000;

/** Sign-in requests one address may make in a minute, and the addresses counted at once. */
export const SIGN_INS_PER_MINUTE = 10;
const MAX_ADDRESSES = 10_000;

/** The longest message Didi can send. */
export const MAX_MESSAGE_CHARS = 8_000;

/** How long `GET /workspace?wait=1` is held when nothing changes (D-594). */
export const WAIT_MS = 25_000;
/**
 * How often a held request looks again by itself. A message of the chat ends the wait at once, but a
 * move the runner records is only seen by looking.
 */
const LOOK_AGAIN_MS = 3_000;

export interface AppHandlerOptions {
  store: Pick<
    AppStore,
    "readRecords" | "changeSetting" | "useModel" | "addAnswer" | "addClosure"
  >;
  sessions: Sessions;
  google: GoogleSignIn;
  passkeys: Passkeys;
  chat: Pick<
    Chat,
    | "say"
    | "tryAgain"
    | "pick"
    | "build"
    | "startAnyway"
    | "createProject"
    | "startWaiting"
    | "changed"
  >;
  /** A whole conversation, for the messages before the newest ones. */
  readChat(id: string): Promise<ChatRecord | null>;
  /** The page of the drawing in a message, as its model wrote it. */
  readDrawingPage(messageId: string): Promise<string | null>;
  /** Who is on the team and how it works (ADR 0137). It only changes with a new image. */
  teamGuide: TeamGuide;
  /** The one Google account that may sign in. */
  ownerAccountId: string;
  /** The app's own address, for example https://foreman.didi.build. */
  origin: string;
  /** Where Didi answers a request that the app cannot take. */
  answerPage: string;
  now: () => Date;
  logger: Logger;
}

const same = (a: string, b: string): boolean =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The Android app's session. No browser adds this header by itself, so no other site can use it. */
const bearerOf = (request: IncomingMessage): string | undefined =>
  /^Bearer (\S+)$/.exec(request.headers.authorization ?? "")?.[1];

const tokenOf = (request: IncomingMessage): string | undefined =>
  bearerOf(request) ?? cookieOf(request, SESSION_COOKIE);

/**
 * Sends the browser back to the Android app. A page and not a redirect, because Chrome may refuse
 * to open an app without a tap, and then the button is there.
 */
function returnToAndroid(response: ServerResponse, code: string | null): void {
  const link = code === null ? ANDROID_RETURN : `${ANDROID_RETURN}?code=${code}`;
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
  });
  response.end(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta http-equiv="refresh" content="0;url=${link}">
<title>Back to Foreman</title>
<style>body{font:1.1rem system-ui;text-align:center;padding:30vh 1rem 0;color-scheme:light dark}</style>
<a href="${link}">Open Foreman</a>
</html>
`);
}

/** At most a fixed number of requests per address in each clock minute. */
function createLimit(now: () => Date): (request: IncomingMessage) => boolean {
  let minute = -1;
  let counts = new Map<string, number>();
  return (request) => {
    const current = Math.floor(now().getTime() / 60_000);
    if (current !== minute) {
      minute = current;
      counts = new Map();
    }
    // Cloudflare sets this header itself on every request it passes to the tunnel.
    const address = String(request.headers["cf-connecting-ip"] ?? "unknown");
    if (!counts.has(address) && counts.size >= MAX_ADDRESSES) return false;
    const count = (counts.get(address) ?? 0) + 1;
    counts.set(address, count);
    return count <= SIGN_INS_PER_MINUTE;
  };
}

export function createAppHandler(options: AppHandlerOptions): RequestHandler {
  const {
    store,
    sessions,
    google,
    passkeys,
    chat,
    readChat,
    readDrawingPage,
    teamGuide,
    ownerAccountId,
    origin,
    answerPage,
    now,
    logger,
  } = options;
  const mayTrySignIn = createLimit(now);
  const appCodes = createAppCodes(now);
  const reported = new Set<string>();

  /** One line for each odd item, not one for each time the app asks. */
  function reportLeftOut(leftOut: { nodeId: string; state: string }[]): void {
    for (const { nodeId, state } of leftOut) {
      const key = `${nodeId}:${state}`;
      if (reported.has(key)) continue;
      reported.add(key);
      logger.warn("an item has a state the app does not know", { nodeId, state });
    }
  }

  const session: Route = async (request, response) => {
    const signedIn = (await sessions.find(tokenOf(request))) !== null;
    sendJson(response, 200, { signedIn });
  };

  const limited =
    (route: Route): Route =>
    async (request, response) => {
      if (mayTrySignIn(request)) await route(request, response);
      else sendText(response, 429, "Too many tries. Wait a minute and try again.");
    };

  function goToGoogle(response: ServerResponse, appChallenge?: string): void {
    const [state, nonce, verifier] = [randomToken(), randomToken(), randomToken()];
    response.setHeader(
      "set-cookie",
      setCookie(
        SIGN_IN_COOKIE,
        [state, nonce, verifier, appChallenge ?? ""].join("."),
        SIGN_IN_SECONDS,
      ),
    );
    const location = google.authorizeUrl({
      state,
      nonce,
      challenge: challengeOf(verifier),
      // Any app on the phone can open the Android route, so it never finishes without Didi.
      askEveryTime: appChallenge !== undefined,
    });
    redirect(response, location);
  }

  const startSignIn: Route = async (_request, response) => goToGoogle(response);

  const startAndroidSignIn: Route = async (request, response) => {
    const challenge = queryOf(request.url).get("challenge");
    if (isChallenge(challenge)) goToGoogle(response, challenge);
    else sendText(response, 400, "Open Foreman and sign in from there.");
  };

  const finishSignIn: Route = async (request, response) => {
    const spent = setCookie(SIGN_IN_COOKIE, "", 0);
    response.setHeader("set-cookie", spent);
    const query = queryOf(request.url);
    const [state = "", nonce = "", verifier = "", appChallenge = ""] = (
      cookieOf(request, SIGN_IN_COOKIE) ?? ""
    ).split(".");
    const code = query.get("code");
    if (
      state === "" ||
      nonce === "" ||
      verifier === "" ||
      !same(state, query.get("state") ?? "")
    ) {
      sendText(response, 400, "This sign-in has expired. Open Foreman and try again.");
      return;
    }
    // Didi went back from Google's page without choosing an account.
    if (code === null) {
      if (appChallenge === "") redirect(response, `${origin}/`);
      else returnToAndroid(response, null);
      return;
    }
    let accountId: string;
    try {
      accountId = await google.accountId({ code, verifier, nonce, now: now() });
    } catch (error) {
      if (!(error instanceof GoogleSignInError)) throw error;
      logger.warn("sign-in failed", { step: error.step, problem: error.message });
      sendText(
        response,
        502,
        "Google did not confirm the sign-in. Open Foreman and try again.",
      );
      return;
    }
    if (!same(accountId, ownerAccountId)) {
      logger.warn("sign-in refused", { reason: "another account" });
      sendText(
        response,
        403,
        `This Google account cannot open Foreman. Its account id is ${accountId}.`,
      );
      return;
    }
    if (appChallenge !== "") {
      returnToAndroid(response, appCodes.issue(appChallenge));
      return;
    }
    const token = await sessions.start();
    logger.info("signed in", { with: "google", app: "web" });
    response.setHeader("set-cookie", [
      spent,
      setCookie(SESSION_COOKIE, token, SESSION_MAX_MS / 1000),
    ]);
    redirect(response, `${origin}/`);
  };

  /** The Android app trades its code and its secret for a session of its own. */
  const startAndroidSession: Route = async (request, response) => {
    const { code, verifier } = await readFields(request);
    if (
      typeof code !== "string" ||
      typeof verifier !== "string" ||
      !appCodes.redeem(code, verifier)
    ) {
      sendJson(response, 400, { error: "expired" });
      return;
    }
    const token = await sessions.start();
    logger.info("signed in", { with: "google", app: "android" });
    sendJson(response, 200, { token });
  };

  const signOut: Route = async (request, response) => {
    const token = tokenOf(request);
    if (token !== undefined && token !== "") await sessions.end(token);
    response.setHeader("set-cookie", setCookie(SESSION_COOKIE, "", 0));
    sendNothing(response);
  };

  /** Runs a passkey step, and answers for one that is not accepted. */
  const passkeyStep =
    (route: Route): Route =>
    async (request, response) => {
      try {
        await route(request, response);
      } catch (error) {
        if (!(error instanceof PasskeyError)) throw error;
        logger.warn("passkey refused", { problem: error.message });
        sendJson(response, 400, { error: "not accepted" });
      }
    };

  const passkeySignInOptions: Route = async (_request, response) =>
    sendJson(response, 200, await passkeys.signInOptions());

  const passkeySignIn: Route = async (request, response) => {
    const used = await passkeys.signIn((await readFields(request)).answer);
    const token = await sessions.start(used.id);
    const onWeb = used.origin === origin;
    logger.info("signed in", { with: "passkey", app: onWeb ? "web" : "android" });
    if (!onWeb) {
      sendJson(response, 200, { token });
      return;
    }
    response.setHeader(
      "set-cookie",
      setCookie(SESSION_COOKIE, token, SESSION_MAX_MS / 1000),
    );
    sendNothing(response);
  };

  const listPasskeys: Route = async (_request, response) =>
    sendJson(response, 200, { passkeys: await passkeys.list() });

  /** The session, when Didi signed in with Google a moment ago. Otherwise answers and gives null. */
  async function freshSession(request: IncomingMessage, response: ServerResponse) {
    const current = await sessions.find(tokenOf(request));
    const isFresh =
      current?.signedInWith === "google" &&
      now().getTime() - current.createdAt.getTime() < REGISTER_WITHIN_MS;
    if (isFresh) return current;
    sendJson(response, 403, { error: "sign in with Google again" });
    return null;
  }

  const registrationOptions: Route = async (request, response) => {
    if ((await freshSession(request, response)) !== null)
      sendJson(response, 200, await passkeys.registrationOptions());
  };

  const registerPasskey: Route = async (request, response) => {
    const current = await freshSession(request, response);
    if (current === null) return;
    const { answer, name } = await readFields(request);
    const id = await passkeys.register(answer, name);
    await sessions.setPasskey(current, id);
    logger.info("passkey added");
    sendJson(response, 201, { id });
  };

  const removePasskey: Route = async (request, response) => {
    const { id } = await readFields(request);
    if (typeof id === "string") await passkeys.remove(id);
    logger.info("passkey removed");
    sendNothing(response);
  };

  /** The app's whole answer now, with its tag. */
  async function workspaceNow(): Promise<{ body: string; tag: string }> {
    const at = now();
    const result = appWorkspace(await store.readRecords(at), at);
    reportLeftOut(result.leftOut);
    const body = JSON.stringify({ ...result.workspace, answerPage });
    const tag = `"${createHash("sha256").update(body).digest("base64url")}"`;
    return { body, tag };
  }

  const workspace: Route = async (request, response) => {
    // Cloudflare marks the tag as weak when it compresses the answer.
    const known = request.headers["if-none-match"]?.replace(/^W\//, "");
    const looks =
      queryOf(request.url).get("wait") === "1" ? Math.ceil(WAIT_MS / LOOK_AGAIN_MS) : 0;
    const gone = new AbortController();
    response.on("close", () => gone.abort());

    // It listens before it looks, so a change during the look is not missed.
    const listen = () =>
      looks > 0 ? chat.changed(LOOK_AGAIN_MS, gone.signal) : Promise.resolve();
    let change = listen();
    let current = await workspaceNow();
    for (let look = 0; look < looks && current.tag === known; look += 1) {
      await change;
      if (gone.signal.aborted) return;
      change = listen();
      current = await workspaceNow();
    }

    response.setHeader("etag", current.tag);
    if (current.tag === known) {
      response.writeHead(304);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(current.body);
  };

  /** Adds something to a conversation, and answers for one that is not there. */
  async function addToChat(
    request: IncomingMessage,
    response: ServerResponse,
    add: (chatId: string, id: string, text: unknown) => Promise<boolean> | null,
  ): Promise<void> {
    const { chatId, id, text } = await readFields(request);
    const added =
      typeof chatId === "string" && typeof id === "string" && UUID.test(id)
        ? add(chatId, id, text)
        : null;
    if (added === null) sendJson(response, 400, { error: "not a message" });
    else if (await added) sendNothing(response);
    else sendJson(response, 404, { error: "no such conversation" });
  }

  const sendMessage: Route = (request, response) =>
    addToChat(request, response, (chatId, id, text) =>
      typeof text === "string" && text.trim() !== "" && text.length <= MAX_MESSAGE_CHARS
        ? chat.say(chatId, id, text)
        : null,
    );

  const tryAgain: Route = (request, response) =>
    addToChat(request, response, (chatId, id) => chat.tryAgain(chatId, id));

  /**
   * The picture of a drawing, for a closed frame (ADR 0142). It goes out as a field of a JSON answer
   * and never as a page, so nothing in it can run on the app's own address.
   */
  const showDrawing: Route = async (request, response) => {
    const query = queryOf(request.url);
    const messageId = query.get("messageId") ?? "";
    const record = UUID.test(messageId)
      ? await readChat(query.get("chatId") ?? "")
      : null;
    const drawing = record?.events.filter(isDrawing).find(({ id }) => id === messageId);
    const page = drawing === undefined ? null : await readDrawingPage(messageId);
    if (drawing === undefined || page === null)
      sendJson(response, 404, { error: "no such drawing" });
    else sendJson(response, 200, { frame: drawingFrame(page, drawing.card.drawing) });
  };

  /** Didi's choices on a drawing. The thread gets them as a message of Didi's. */
  const pickDrawing: Route = async (request, response) => {
    const { chatId, id, messageId, choices } = await readFields(request);
    if (
      typeof chatId !== "string" ||
      typeof id !== "string" ||
      !UUID.test(id) ||
      typeof messageId !== "string" ||
      !Array.isArray(choices) ||
      !choices.every((choice): choice is number => Number.isInteger(choice))
    ) {
      sendJson(response, 400, { error: "not a pick" });
      return;
    }
    const kept = await chat.pick(chatId, id, { messageId, choices });
    if (kept === "unknown") sendJson(response, 404, { error: "no such drawing" });
    else if (kept === "stale")
      sendJson(response, 409, { error: "the drawing changed" });
    else sendNothing(response);
  };

  /** "Build it": approves exactly the plan the app shows (ADR 0129). */
  const buildWork: Route = async (request, response) => {
    const { workId, version, hash } = await readFields(request);
    if (
      typeof workId !== "string" ||
      !Number.isInteger(version) ||
      typeof hash !== "string"
    ) {
      sendJson(response, 400, { error: "not a plan" });
      return;
    }
    const tap = await chat.build(workId, version as number, hash);
    if (tap === "unknown") sendJson(response, 404, { error: "no such work" });
    else if (tap === "stale") sendJson(response, 409, { error: "the plan changed" });
    else sendNothing(response);
  };

  /** "Start it anyway": the build no longer waits for other work (ADR 0135). */
  const startAnyway: Route = async (request, response) => {
    const { workId } = await readFields(request);
    if (typeof workId !== "string")
      sendJson(response, 400, { error: "not a piece of work" });
    else if (await chat.startAnyway(workId)) sendNothing(response);
    else sendJson(response, 404, { error: "no such build" });
  };

  /** "Create project" and "Try again": approves exactly the card of that message (ADR 0139). */
  const createProject: Route = async (request, response) => {
    const { messageId } = await readFields(request);
    if (typeof messageId !== "string" || !UUID.test(messageId)) {
      sendJson(response, 400, { error: "not a project" });
      return;
    }
    const tap = await chat.createProject(messageId);
    if (tap === "unknown") sendJson(response, 404, { error: "no such project" });
    else if (tap === "stale") sendJson(response, 409, { error: "the card changed" });
    else sendNothing(response);
  };

  /** Didi's answer to an open request (ADR 0131). The runner takes it from the store. */
  const answerRequest: Route = async (request, response) => {
    const answer = readAppAnswer(await readFields(request));
    if (answer === null || !UUID.test(answer.requestId)) {
      sendJson(response, 400, { error: "not an answer" });
      return;
    }
    const result = await store.addAnswer(answer, now());
    if (result.kept === "refused") {
      sendJson(response, 422, { error: result.problem });
      return;
    }
    if (result.kept === "closed") {
      sendJson(response, 409, { error: "already answered" });
      return;
    }
    logger.info("request answered", { requestId: answer.requestId });
    sendNothing(response);
    // Also after a repeat, since Didi may tap again because nothing moved.
    await chat.startWaiting();
  };

  /** Closes or reopens a plan, or archives or restores a project (ADR 0134). */
  const changeClosure: Route = async (request, response) => {
    const change = readClosureChange(await readFields(request));
    if (change === null) {
      sendJson(response, 400, { error: "not a mark" });
      return;
    }
    if (!(await store.addClosure(change, now()))) {
      sendJson(response, 404, { error: "no such plan or project" });
      return;
    }
    const { workId, projectId, mark } = change;
    logger.info("closure changed", { workId, projectId, mark });
    sendNothing(response);
    // A tap on "Build it" may wait in what is open again, or for what is done now (ADR 0135).
    if (mark === "reopened" || mark === "already_done") await chat.startWaiting();
  };

  /** Changes one setting (D-601). It works while Windmill is down, so a pause always takes. */
  const changeSetting: Route = async (request, response) => {
    const fields = await readFields(request);
    const change = settingChange(fields);
    if (change === null) {
      sendJson(response, 400, { error: "not a setting" });
      return;
    }
    if (!(await store.changeSetting(change))) {
      sendJson(response, 404, { error: "no such project" });
      return;
    }
    logger.info("setting changed", { key: change.key });
    sendNothing(response);
    if (fields.name === "paused" && fields.value === false) await chat.startWaiting();
  };

  /** Gives a tested job another model, from its next run on (D-667). */
  const useModel: Route = async (request, response) => {
    const change = modelChange(await readFields(request));
    if (change === null) {
      sendJson(response, 400, { error: "not a job and a model" });
      return;
    }
    if (!(await store.useModel(change))) {
      sendJson(response, 409, { error: "the job may not use this model" });
      return;
    }
    logger.info("model changed", { job: change.job, model: change.model });
    sendNothing(response);
  };

  /** The messages before one the app has, newest page first and oldest message first. */
  const olderMessages: Route = async (request, response) => {
    const query = queryOf(request.url);
    const record = await readChat(query.get("chatId") ?? "");
    const all = record === null ? [] : appMessages(record.events, record.projectTaps);
    const end = all.findIndex(({ id }) => id === query.get("before"));
    if (end === -1) {
      sendJson(response, 404, { error: "no such message" });
      return;
    }
    const start = Math.max(0, end - NEWEST_MESSAGES);
    sendJson(response, 200, { messages: all.slice(start, end), hasOlder: start > 0 });
  };

  const showTeamGuide: Route = async (_request, response) =>
    sendJson(response, 200, teamGuide);

  const signedIn =
    (route: Route): Route =>
    async (request, response) => {
      if ((await sessions.find(tokenOf(request))) !== null)
        await route(request, response);
      else sendJson(response, 401, { error: "not signed in" });
    };

  const routes: Record<AppRoute, Route> = {
    "GET /api/app/session": session,
    "GET /api/app/sign-in/google": limited(startSignIn),
    "GET /api/app/sign-in/android": limited(startAndroidSignIn),
    "GET /api/app/sign-in/google/callback": limited(finishSignIn),
    "POST /api/app/sign-in/android/session": limited(startAndroidSession),
    "POST /api/app/sign-in/passkey/options": limited(passkeySignInOptions),
    "POST /api/app/sign-in/passkey": limited(passkeyStep(passkeySignIn)),
    "POST /api/app/sign-out": signedIn(signOut),
    "GET /api/app/passkeys": signedIn(listPasskeys),
    "POST /api/app/passkeys/options": signedIn(registrationOptions),
    "POST /api/app/passkeys": signedIn(passkeyStep(registerPasskey)),
    "POST /api/app/passkeys/remove": signedIn(removePasskey),
    "GET /api/app/workspace": signedIn(workspace),
    "GET /api/app/team-guide": signedIn(showTeamGuide),
    "GET /api/app/messages": signedIn(olderMessages),
    "POST /api/app/messages": signedIn(sendMessage),
    "POST /api/app/messages/try-again": signedIn(tryAgain),
    "GET /api/app/drawings": signedIn(showDrawing),
    "POST /api/app/drawings/pick": signedIn(pickDrawing),
    "POST /api/app/works/build": signedIn(buildWork),
    "POST /api/app/works/start-anyway": signedIn(startAnyway),
    "POST /api/app/projects/create": signedIn(createProject),
    "POST /api/app/requests/answer": signedIn(answerRequest),
    "POST /api/app/closures": signedIn(changeClosure),
    "POST /api/app/settings": signedIn(changeSetting),
    "POST /api/app/models": signedIn(useModel),
  };

  return async (request, response) => {
    const name = `${request.method} ${pathOnly(request.url)}`;
    if (!isRoute(name)) return false;
    response.setHeader("cache-control", "no-store");
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("referrer-policy", "no-referrer");
    // A browser names the page a change comes from, and no other site can fake it. The Android app
    // is no page. Its session comes in a header that no browser adds by itself.
    const proven = PROVES_ITSELF.includes(name) || bearerOf(request) !== undefined;
    if (request.method !== "GET" && !proven && request.headers.origin !== origin) {
      sendJson(response, 403, { error: "wrong origin" });
      return true;
    }
    await routes[name](request, response);
    return true;
  };
}

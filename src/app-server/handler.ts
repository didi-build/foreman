// The app service's routes (ADR 0126), all under /api/app on the app's own address. A request with
// no valid session gets no data. Nothing here logs a cookie, a code, a token or an account id.
import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { AppStore } from "../adapters/store-postgres/app-store.ts";
import { appWorkspace } from "../core/app-workspace.ts";
import type { Logger } from "../service-kit/logger.ts";
import {
  pathOnly,
  queryOf,
  sendJson,
  type RequestHandler,
} from "../service-kit/server.ts";
import { GoogleSignInError, type GoogleSignIn } from "./google.ts";
import { randomToken, SESSION_MAX_MS, type Sessions } from "./sessions.ts";

export const APP_API = "/api/app";
export const GOOGLE_CALLBACK_PATH = `${APP_API}/sign-in/google/callback`;

const SESSION_COOKIE = "__Host-foreman";
/** Holds the state, the nonce and the PKCE verifier while Didi is at Google. */
const SIGN_IN_COOKIE = "__Host-foreman-sign-in";
const SIGN_IN_SECONDS = 10 * 60;

/** Sign-in requests one address may make in a minute, and the addresses counted at once. */
export const SIGN_INS_PER_MINUTE = 10;
const MAX_ADDRESSES = 10_000;

export interface AppHandlerOptions {
  store: Pick<AppStore, "readRecords">;
  sessions: Sessions;
  google: GoogleSignIn;
  /** The one Google account that may sign in. */
  ownerAccountId: string;
  /** The app's own address, for example https://foreman.didi.build. */
  origin: string;
  /** Where Didi answers a request until the app can. */
  answerPage: string;
  now: () => Date;
  logger: Logger;
}

type Route = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

function cookieOf(request: IncomingMessage, name: string): string | undefined {
  for (const pair of (request.headers.cookie ?? "").split(";")) {
    const at = pair.indexOf("=");
    if (at !== -1 && pair.slice(0, at).trim() === name)
      return pair.slice(at + 1).trim();
  }
  return undefined;
}

const setCookie = (name: string, value: string, seconds: number): string =>
  `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;

const same = (a: string, b: string): boolean =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function redirect(response: ServerResponse, location: string): void {
  response.writeHead(302, { location });
  response.end();
}

function sendText(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  response.end(text);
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
  const { store, sessions, google, ownerAccountId, origin, answerPage, now, logger } =
    options;
  const mayTrySignIn = createLimit(now);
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
    const signedIn = await sessions.isValid(cookieOf(request, SESSION_COOKIE));
    sendJson(response, 200, { signedIn });
  };

  const startSignIn: Route = async (request, response) => {
    if (!mayTrySignIn(request)) {
      sendText(response, 429, "Too many tries. Wait a minute and try again.");
      return;
    }
    const [state, nonce, verifier] = [randomToken(), randomToken(), randomToken()];
    response.setHeader(
      "set-cookie",
      setCookie(SIGN_IN_COOKIE, `${state}.${nonce}.${verifier}`, SIGN_IN_SECONDS),
    );
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    redirect(response, google.authorizeUrl({ state, nonce, challenge }));
  };

  const finishSignIn: Route = async (request, response) => {
    if (!mayTrySignIn(request)) {
      sendText(response, 429, "Too many tries. Wait a minute and try again.");
      return;
    }
    const spent = setCookie(SIGN_IN_COOKIE, "", 0);
    response.setHeader("set-cookie", spent);
    const query = queryOf(request.url);
    const [state = "", nonce = "", verifier = ""] = (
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
      redirect(response, `${origin}/`);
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
    const token = await sessions.start();
    logger.info("signed in", { with: "google" });
    response.setHeader("set-cookie", [
      spent,
      setCookie(SESSION_COOKIE, token, SESSION_MAX_MS / 1000),
    ]);
    redirect(response, `${origin}/`);
  };

  const signOut: Route = async (request, response) => {
    const token = cookieOf(request, SESSION_COOKIE);
    if (token !== undefined && token !== "") await sessions.end(token);
    response.setHeader("set-cookie", setCookie(SESSION_COOKIE, "", 0));
    response.writeHead(204);
    response.end();
  };

  const workspace: Route = async (request, response) => {
    const result = appWorkspace(await store.readRecords(), now());
    reportLeftOut(result.leftOut);
    const body = JSON.stringify({ ...result.workspace, answerPage });
    const tag = `"${createHash("sha256").update(body).digest("base64url")}"`;
    response.setHeader("etag", tag);
    // Cloudflare marks the tag as weak when it compresses the answer.
    if (request.headers["if-none-match"]?.replace(/^W\//, "") === tag) {
      response.writeHead(304);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(body);
  };

  const signedIn =
    (route: Route): Route =>
    async (request, response) => {
      if (await sessions.isValid(cookieOf(request, SESSION_COOKIE)))
        await route(request, response);
      else sendJson(response, 401, { error: "not signed in" });
    };

  const routes = new Map<string, Route>([
    [`GET ${APP_API}/session`, session],
    [`GET ${APP_API}/sign-in/google`, startSignIn],
    [`GET ${GOOGLE_CALLBACK_PATH}`, finishSignIn],
    [`POST ${APP_API}/sign-out`, signedIn(signOut)],
    [`GET ${APP_API}/workspace`, signedIn(workspace)],
  ]);

  return async (request, response) => {
    const route = routes.get(`${request.method} ${pathOnly(request.url)}`);
    if (route === undefined) return false;
    response.setHeader("cache-control", "no-store");
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("referrer-policy", "no-referrer");
    // A browser names the page a change comes from, and no other site can fake it.
    if (request.method !== "GET" && request.headers.origin !== origin) {
      sendJson(response, 403, { error: "wrong origin" });
      return true;
    }
    await route(request, response);
    return true;
  };
}

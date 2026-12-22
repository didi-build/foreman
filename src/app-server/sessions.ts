// The app's sessions (ADR 0126, D-582): a random token in the browser's cookie, and only its
// SHA-256 hash in the database. A session ends 30 days after its last use, 90 days after it
// started, or at once when Didi signs out.
import { createHash, randomBytes } from "node:crypto";

import type { AppStore } from "../adapters/store-postgres/app-store.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_IDLE_MS = 30 * DAY_MS;
export const SESSION_MAX_MS = 90 * DAY_MS;
/** The app asks every few seconds, so a use is written down at most this often. */
const TOUCH_EVERY_MS = 60 * 60 * 1000;

export type SessionStore = Pick<
  AppStore,
  "createSession" | "findSession" | "touchSession" | "endSession"
>;

export interface Sessions {
  /** Starts a session and returns its token, which is not kept anywhere else. */
  start(): Promise<string>;
  isValid(token: string | undefined): Promise<boolean>;
  end(token: string): Promise<void>;
}

/** 256 random bits, safe in a cookie and a URL. */
export const randomToken = (): string => randomBytes(32).toString("base64url");

const hashOf = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

export function createSessions(store: SessionStore, now: () => Date): Sessions {
  return {
    async start() {
      const token = randomToken();
      const at = now();
      await store.createSession({
        tokenHash: hashOf(token),
        createdAt: at,
        lastUsedAt: at,
        expiresAt: new Date(at.getTime() + SESSION_MAX_MS),
      });
      return token;
    },

    async isValid(token) {
      if (token === undefined || token === "") return false;
      const session = await store.findSession(hashOf(token));
      if (session === null) return false;
      const at = now();
      const unusedMs = at.getTime() - session.lastUsedAt.getTime();
      if (at >= session.expiresAt || unusedMs >= SESSION_IDLE_MS) return false;
      if (unusedMs >= TOUCH_EVERY_MS) await store.touchSession(session.tokenHash, at);
      return true;
    },

    end: (token) => store.endSession(hashOf(token), now()),
  };
}

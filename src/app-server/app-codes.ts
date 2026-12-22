// The codes that hand a finished sign-in from the phone's browser to the Android app (D-589). A
// code works once, for one minute, and only with the secret whose hash the app sent at the start.
// So another app that catches the link gets nothing. They are kept in memory only: there is one
// app-server pod, and a restart in that minute costs Didi one more tap.
import { createHash } from "node:crypto";

import { randomToken } from "./sessions.ts";

const CODE_LIFETIME_MS = 60_000;

/** A SHA-256 hash in base64url without padding, as PKCE sends it (RFC 7636). */
export const isChallenge = (value: string | null): value is string =>
  value !== null && /^[A-Za-z0-9_-]{43}$/.test(value);

export const challengeOf = (verifier: string): string =>
  createHash("sha256").update(verifier).digest("base64url");

export interface AppCodes {
  issue(challenge: string): string;
  /** Uses the code up, right or wrong, and says whether it was good for this verifier. */
  redeem(code: string, verifier: string): boolean;
}

export function createAppCodes(now: () => Date): AppCodes {
  const waiting = new Map<string, { challenge: string; expiresAt: number }>();
  return {
    issue(challenge) {
      const at = now().getTime();
      for (const [code, { expiresAt }] of waiting)
        if (expiresAt <= at) waiting.delete(code);
      const code = randomToken();
      waiting.set(code, { challenge, expiresAt: at + CODE_LIFETIME_MS });
      return code;
    },
    redeem(code, verifier) {
      const found = waiting.get(code);
      waiting.delete(code);
      return (
        found !== undefined &&
        now().getTime() < found.expiresAt &&
        challengeOf(verifier) === found.challenge
      );
    },
  };
}

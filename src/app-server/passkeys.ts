// Passkeys for the app (ADR 0126 slice 3c, D-393). After a Google sign-in a device can register a
// passkey, and from then on it signs in with that alone. The WebAuthn checks are the library's;
// this module decides what is asked for, keeps the open challenges and stores the result.
//
// - A passkey always asks for Didi's fingerprint, face or screen lock (user verification).
// - A challenge works once, for five minutes, and only for what it was made for. Challenges are in
//   memory only, as the Android codes are: there is one app-server pod.
// - The device is not asked to identify its maker or model.
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";

import type { AppStore } from "../adapters/store-postgres/app-store.ts";
import { randomToken } from "./sessions.ts";

const CHALLENGE_LIFETIME_MS = 5 * 60_000;
const MAX_NAME_CHARS = 60;
/**
 * The one user's handle. It is the same for every passkey, so a device that registers again
 * replaces its old one, and it says nothing about Didi.
 */
const USER_HANDLE = new TextEncoder().encode("foreman-owner");

export type PasskeyStore = Pick<
  AppStore,
  "addPasskey" | "findPasskey" | "listPasskeys" | "usePasskey" | "removePasskey"
>;

/** A passkey's answer was wrong, expired or unreadable. The message is safe to log. */
export class PasskeyError extends Error {}

export interface PasskeySummary {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface Passkeys {
  registrationOptions(): Promise<PublicKeyCredentialCreationOptionsJSON>;
  /** Checks and stores a new passkey. Returns its id. */
  register(answer: unknown, name: unknown): Promise<string>;
  signInOptions(): Promise<PublicKeyCredentialRequestOptionsJSON>;
  /** Checks a sign-in. Returns the passkey's id and the web page or app it was used in. */
  signIn(answer: unknown): Promise<{ id: string; origin: string }>;
  list(): Promise<PasskeySummary[]>;
  /** Removes a passkey and ends every session of its device. */
  remove(id: string): Promise<void>;
}

/** The origin an Android app signs with: its signing certificate's hash. */
export const androidOrigin = (certificateSha256: string): string =>
  `android:apk-key-hash:${Buffer.from(certificateSha256.replaceAll(":", ""), "hex").toString("base64url")}`;

type Purpose = "register" | "sign-in";

function createChallenges(now: () => Date) {
  const open = new Map<string, { purpose: Purpose; expiresAt: number }>();
  return {
    issue(purpose: Purpose): string {
      const at = now().getTime();
      for (const [challenge, { expiresAt }] of open)
        if (expiresAt <= at) open.delete(challenge);
      const challenge = randomToken();
      open.set(challenge, { purpose, expiresAt: at + CHALLENGE_LIFETIME_MS });
      return challenge;
    },
    /** Uses the challenge up and says whether it was good. */
    redeem(purpose: Purpose, challenge: string): boolean {
      const found = open.get(challenge);
      open.delete(challenge);
      return found?.purpose === purpose && now().getTime() < found.expiresAt;
    },
  };
}

/** The library throws on an answer it does not accept. Its message names no secret. */
async function checked<T extends { verified: boolean }>(
  verify: () => Promise<T>,
): Promise<T> {
  let result: T;
  try {
    result = await verify();
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    throw new PasskeyError(code || "the answer could not be read");
  }
  if (!result.verified) throw new PasskeyError("the signature is wrong");
  return result;
}

const nameOf = (name: unknown): string =>
  (typeof name === "string" ? name.trim().slice(0, MAX_NAME_CHARS) : "") ||
  "Unnamed device";

export function createPasskeys(options: {
  store: PasskeyStore;
  /** The app's own address. Passkeys belong to its host name. */
  origin: string;
  /** The Android app's origin, once its signing key exists. */
  androidOrigin: string | null;
  now: () => Date;
}): Passkeys {
  const { store, origin, now } = options;
  const rpID = new URL(origin).hostname;
  const expected = {
    expectedOrigin: [origin, options.androidOrigin].filter((one) => one !== null),
    expectedRPID: rpID,
    requireUserVerification: true,
  };
  const challenges = createChallenges(now);

  return {
    async registrationOptions() {
      const known = await store.listPasskeys();
      return generateRegistrationOptions({
        rpName: "Foreman",
        rpID,
        userName: "Foreman",
        userID: USER_HANDLE,
        challenge: Buffer.from(challenges.issue("register"), "base64url"),
        timeout: CHALLENGE_LIFETIME_MS,
        attestationType: "none",
        excludeCredentials: known.map(({ id, transports }) => ({ id, transports })),
        authenticatorSelection: {
          residentKey: "required",
          userVerification: "required",
        },
      });
    },

    async register(answer, name) {
      const { registrationInfo } = await checked(() =>
        verifyRegistrationResponse({
          ...expected,
          response: answer as RegistrationResponseJSON,
          expectedChallenge: (challenge) => challenges.redeem("register", challenge),
        }),
      );
      const { id, publicKey, counter, transports } = registrationInfo!.credential;
      await store.addPasskey({
        id,
        publicKey,
        counter,
        transports: transports ?? [],
        name: nameOf(name),
        createdAt: now(),
      });
      return id;
    },

    signInOptions: () =>
      generateAuthenticationOptions({
        rpID,
        challenge: Buffer.from(challenges.issue("sign-in"), "base64url"),
        timeout: CHALLENGE_LIFETIME_MS,
        userVerification: "required",
      }),

    async signIn(answer) {
      const response = answer as AuthenticationResponseJSON | undefined;
      const id = response?.id;
      const passkey = typeof id === "string" ? await store.findPasskey(id) : null;
      if (response === undefined || passkey === null)
        throw new PasskeyError("not a passkey Foreman knows");
      const { authenticationInfo } = await checked(() =>
        verifyAuthenticationResponse({
          ...expected,
          response,
          expectedChallenge: (challenge) => challenges.redeem("sign-in", challenge),
          credential: { ...passkey, publicKey: new Uint8Array(passkey.publicKey) },
        }),
      );
      await store.usePasskey(passkey.id, authenticationInfo.newCounter, now());
      return { id: passkey.id, origin: authenticationInfo.origin };
    },

    async list() {
      return (await store.listPasskeys()).map(
        ({ id, name, createdAt, lastUsedAt }) => ({
          id,
          name,
          createdAt: createdAt.toISOString(),
          lastUsedAt: lastUsedAt?.toISOString() ?? null,
        }),
      );
    },

    remove: (id) => store.removePasskey(id, now()),
  };
}

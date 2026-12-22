// Sign-in with Google (ADR 0126, D-581): OpenID Connect's authorization code flow with PKCE. It
// asks only for `openid`, so Google sends an account id (`sub`) and no name or email. Errors name
// the step that failed and never a code, a token or an account id.
import { createPublicKey, verify, type JsonWebKey } from "node:crypto";

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
/** The two addresses the service calls, and the only ones its egress proxy lets through. */
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";
/** Google's documentation names both forms. */
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const TIMEOUT_MS = 10_000;

export type GoogleStep = "token" | "keys" | "id_token";

export class GoogleSignInError extends Error {
  readonly step: GoogleStep;

  constructor(step: GoogleStep, problem: string) {
    super(`Google sign-in failed at the ${step} step: ${problem}`);
    this.name = "GoogleSignInError";
    this.step = step;
  }
}

export interface GoogleOptions {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Tests stand in for Google here. */
  fetch?: typeof fetch;
}

export interface GoogleSignIn {
  authorizeUrl(request: {
    state: string;
    nonce: string;
    challenge: string;
    /** Always show Google's account page, also when one account is already signed in. */
    askEveryTime: boolean;
  }): string;
  /** The signed-in account's id, once everything Google sent has been checked. */
  accountId(answer: {
    code: string;
    verifier: string;
    nonce: string;
    now: Date;
  }): Promise<string>;
}

type Claims = Record<string, unknown>;

function decoded(part: string | undefined): Claims {
  try {
    const value: unknown = JSON.parse(
      Buffer.from(part ?? "", "base64url").toString("utf8"),
    );
    if (value !== null && typeof value === "object") return value as Claims;
  } catch {
    // Falls through to the one refusal below.
  }
  throw new GoogleSignInError("id_token", "it cannot be read");
}

export function createGoogleSignIn(options: GoogleOptions): GoogleSignIn {
  const { clientId, clientSecret, redirectUri, fetch: send = fetch } = options;

  async function answerOf(step: GoogleStep, url: string, init?: RequestInit) {
    let response: Response;
    try {
      response = await send(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new GoogleSignInError(step, "no answer");
    }
    if (!response.ok) throw new GoogleSignInError(step, `status ${response.status}`);
    try {
      return (await response.json()) as Claims;
    } catch {
      throw new GoogleSignInError(step, "the answer is not JSON");
    }
  }

  async function checkedClaims(token: string): Promise<Claims> {
    const [header, payload, signature, ...rest] = token.split(".");
    const { alg, kid } = decoded(header);
    if (alg !== "RS256" || signature === undefined || rest.length > 0)
      throw new GoogleSignInError("id_token", "it is not signed as expected");
    const { keys } = await answerOf("keys", GOOGLE_KEYS_URL);
    const key = (
      Array.isArray(keys) ? (keys as (JsonWebKey & { kid?: string })[]) : []
    ).find((candidate) => candidate.kid === kid && candidate.kty === "RSA");
    if (key === undefined)
      throw new GoogleSignInError("id_token", "its key is not one of Google's");
    const signed = verify(
      "RSA-SHA256",
      Buffer.from(`${header}.${payload}`),
      createPublicKey({ key, format: "jwk" }),
      Buffer.from(signature, "base64url"),
    );
    if (!signed) throw new GoogleSignInError("id_token", "its signature is wrong");
    return decoded(payload);
  }

  return {
    authorizeUrl({ state, nonce, challenge, askEveryTime }) {
      const url = new URL(AUTHORIZE_URL);
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "openid",
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: "S256",
        ...(askEveryTime ? { prompt: "select_account" } : {}),
      }).toString();
      return url.toString();
    },

    async accountId({ code, verifier, nonce, now }) {
      const { id_token: token } = await answerOf("token", GOOGLE_TOKEN_URL, {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
        }),
      });
      if (typeof token !== "string")
        throw new GoogleSignInError("token", "no ID token came back");
      const claims = await checkedClaims(token);
      const problem = !ISSUERS.includes(claims.iss as string)
        ? "it is not from Google"
        : claims.aud !== clientId
          ? "it is for another app"
          : typeof claims.exp !== "number" || claims.exp * 1000 <= now.getTime()
            ? "it has expired"
            : claims.nonce !== nonce
              ? "it answers another sign-in"
              : typeof claims.sub !== "string" || claims.sub === ""
                ? "it names no account"
                : null;
      if (problem !== null) throw new GoogleSignInError("id_token", problem);
      return claims.sub as string;
    },
  };
}

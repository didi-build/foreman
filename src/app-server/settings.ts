// The app service's settings (ADR 0126, ADR 0111), only from the environment: PORT, DATABASE_URL (a
// login user in the factory_app role), APP_ORIGIN (the app's own address), ANDROID_CERTIFICATE
// (the SHA-256 fingerprint of the Android app's signing certificate, which is public; empty until
// there is one), MODEL_PROXY (the way to the chat's model), WINDMILL_HOST, WINDMILL_WORKSPACE
// and WINDMILL_PROXY (to start a build, and to link to the Answer a request form), and four
// secrets by path. infra/kubernetes/platform.ts writes them, and its test reads the manifest's
// environment with this same reader. HTTPS_PROXY is Node's own: the image sets NODE_USE_ENV_PROXY.
import { databaseSetting } from "../adapters/store-postgres/tls.ts";
import { APP_WINDMILL_TOKEN_PATH } from "../adapters/windmill/app-flows.ts";
import { parseProxyUrl, windmillSettings } from "../adapters/windmill/client.ts";
import { port, secret, type Setting } from "../service-kit/config.ts";

export const APP_ORIGIN_ENV = "APP_ORIGIN";
export const ANDROID_CERTIFICATE_ENV = "ANDROID_CERTIFICATE";

/** A SHA-256 fingerprint as Android's tools print it: 32 pairs of hex digits. */
export const CERTIFICATE_SHA256 = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/** The egress proxy that adds the model's key (ADR 0128). Empty until the chat is switched on. */
export const MODEL_PROXY_ENV = "MODEL_PROXY";

/** The shared Windmill proxy (ADR 0129). HTTPS_PROXY is the way to Google. */
export const WINDMILL_PROXY_ENV = "WINDMILL_PROXY";

export const GOOGLE_CLIENT_ID_PATH = "platform/app-server/google-client-id";
export const GOOGLE_CLIENT_SECRET_PATH = "platform/app-server/google-client-secret";
/** The one Google account that may sign in. */
export const GOOGLE_ACCOUNT_ID_PATH = "platform/app-server/google-account-id";

const origin = (env: string): Setting<string> => ({
  env,
  parse: (raw) => {
    if (!URL.canParse(raw) || new URL(raw).origin !== raw)
      throw new Error("is not an address such as https://app.example.com");
    return raw;
  },
});

const originOrNone = (env: string): Setting<string | null> => ({
  env,
  fallback: "",
  parse: (raw) => (raw === "" ? null : origin(env).parse(raw)),
});

const certificate = (env: string): Setting<string> => ({
  env,
  fallback: "",
  parse: (raw) => {
    if (raw !== "" && !CERTIFICATE_SHA256.test(raw))
      throw new Error("is not a SHA-256 fingerprint such as AB:CD:…");
    return raw;
  },
});

export function appServerSettings() {
  return {
    port: port("PORT", "8080"),
    database: databaseSetting("DATABASE_URL", 5),
    origin: origin(APP_ORIGIN_ENV),
    androidCertificate: certificate(ANDROID_CERTIFICATE_ENV),
    modelProxy: originOrNone(MODEL_PROXY_ENV),
    ...windmillSettings(APP_WINDMILL_TOKEN_PATH),
    windmillProxy: { env: WINDMILL_PROXY_ENV, parse: parseProxyUrl },
    googleClientId: secret(GOOGLE_CLIENT_ID_PATH),
    googleClientSecret: secret(GOOGLE_CLIENT_SECRET_PATH),
    // No Google account has this id, so nobody gets in until the real one is stored. The refusal
    // shows Didi the id to store.
    ownerAccountId: { ...secret(GOOGLE_ACCOUNT_ID_PATH), fallback: "not-set" },
  } satisfies Record<string, Setting<unknown>>;
}

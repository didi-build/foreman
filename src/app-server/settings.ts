// The app service's settings (ADR 0126, ADR 0111), only from the environment: PORT, DATABASE_URL (a
// login user in the factory_app role), APP_ORIGIN (the app's own address), ANDROID_CERTIFICATE
// (the SHA-256 fingerprint of the Android app's signing certificate, which is public; empty until
// there is one), WINDMILL_HOST and
// WINDMILL_WORKSPACE (only to link to the Answer a request form: it never calls Windmill), and three
// secrets by path. infra/kubernetes/platform.ts writes them, and its test reads the manifest's
// environment with this same reader. HTTPS_PROXY is Node's own: the image sets NODE_USE_ENV_PROXY.
import { databaseSetting } from "../adapters/store-postgres/tls.ts";
import { port, secret, text, type Setting } from "../service-kit/config.ts";

export const APP_ORIGIN_ENV = "APP_ORIGIN";
export const ANDROID_CERTIFICATE_ENV = "ANDROID_CERTIFICATE";

/** A SHA-256 fingerprint as Android's tools print it: 32 pairs of hex digits. */
export const CERTIFICATE_SHA256 = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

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
    database: databaseSetting("DATABASE_URL", 3),
    origin: origin(APP_ORIGIN_ENV),
    androidCertificate: certificate(ANDROID_CERTIFICATE_ENV),
    windmillHost: text("WINDMILL_HOST"),
    windmillWorkspace: text("WINDMILL_WORKSPACE"),
    googleClientId: secret(GOOGLE_CLIENT_ID_PATH),
    googleClientSecret: secret(GOOGLE_CLIENT_SECRET_PATH),
    // No Google account has this id, so nobody gets in until the real one is stored. The refusal
    // shows Didi the id to store.
    ownerAccountId: { ...secret(GOOGLE_ACCOUNT_ID_PATH), fallback: "not-set" },
  } satisfies Record<string, Setting<unknown>>;
}

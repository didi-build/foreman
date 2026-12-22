// The service behind Foreman's app (ADR 0126). Configuration only from the environment (ADR 0111):
// PORT, DATABASE_URL (a login user in the factory_app role), APP_ORIGIN (the app's own address),
// WINDMILL_HOST and WINDMILL_WORKSPACE (only to link to the Answer a request form: it never calls
// Windmill), and three secrets by path: the Google client's id and secret, and the one Google
// account id that may sign in. Until that id is stored, everyone is refused, and the refusal shows
// Didi the id to store. Calls to Google go through the egress proxy in HTTPS_PROXY, which Node
// uses for fetch because the image sets NODE_USE_ENV_PROXY.
import pg from "pg";

import { createAppStore } from "../adapters/store-postgres/app-store.ts";
import { databaseSetting } from "../adapters/store-postgres/tls.ts";
import {
  ConfigError,
  port,
  readConfig,
  secret,
  text,
  type Setting,
} from "../service-kit/config.ts";
import { createLogger } from "../service-kit/logger.ts";
import { exitOnSignals, startService } from "../service-kit/server.ts";
import { createGoogleSignIn } from "./google.ts";
import { createAppHandler, GOOGLE_CALLBACK_PATH } from "./handler.ts";
import { createSessions } from "./sessions.ts";

const NAME = "app-server";
/** The Answer a request form (flows/windmill.yaml). */
const ANSWER_FORM = "f/foreman/answer_request";
const logger = createLogger(NAME);

const origin = (env: string): Setting<string> => ({
  env,
  parse: (raw) => {
    if (!URL.canParse(raw) || new URL(raw).origin !== raw)
      throw new Error("is not an address such as https://app.example.com");
    return raw;
  },
});

let config;
try {
  config = readConfig({
    port: port("PORT", "8080"),
    database: databaseSetting("DATABASE_URL", 3),
    origin: origin("APP_ORIGIN"),
    windmillHost: text("WINDMILL_HOST"),
    windmillWorkspace: text("WINDMILL_WORKSPACE"),
    googleClientId: secret("platform/app-server/google-client-id"),
    googleClientSecret: secret("platform/app-server/google-client-secret"),
    // No Google account has this id, so nobody gets in until the real one is stored.
    ownerAccountId: {
      ...secret("platform/app-server/google-account-id"),
      fallback: "not-set",
    },
  });
} catch (error) {
  logger.error("invalid configuration", {
    problems:
      error instanceof ConfigError ? error.problems : ["unreadable configuration"],
  });
  process.exit(1);
}

// The pool connects on first use, so the service starts before the database is reachable.
const pool = new pg.Pool(config.database);
pool.on("error", (error) =>
  logger.error("database connection error", { errorType: error.name }),
);
const store = createAppStore(pool);
const now = () => new Date();

const service = await startService({
  name: NAME,
  port: config.port,
  logger,
  handle: createAppHandler({
    store,
    sessions: createSessions(store, now),
    google: createGoogleSignIn({
      clientId: config.googleClientId,
      clientSecret: config.googleClientSecret,
      redirectUri: `${config.origin}${GOOGLE_CALLBACK_PATH}`,
    }),
    ownerAccountId: config.ownerAccountId,
    origin: config.origin,
    answerPage: `https://${config.windmillHost}/scripts/get/${ANSWER_FORM}?workspace=${encodeURIComponent(config.windmillWorkspace)}`,
    now,
    logger,
  }),
});
logger.info("listening", { port: service.port });
exitOnSignals(
  { port: service.port, stop: () => service.stop().then(() => pool.end()) },
  logger,
);

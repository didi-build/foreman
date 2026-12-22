// The service behind Foreman's app (ADR 0126). Its settings are in settings.ts. Calls to Google go
// through the egress proxy in HTTPS_PROXY.
import pg from "pg";

import { createAppStore } from "../adapters/store-postgres/app-store.ts";
import { ConfigError, readConfig } from "../service-kit/config.ts";
import { createLogger } from "../service-kit/logger.ts";
import { exitOnSignals, startService } from "../service-kit/server.ts";
import { createGoogleSignIn } from "./google.ts";
import { createAppHandler, GOOGLE_CALLBACK_PATH } from "./handler.ts";
import { androidOrigin, createPasskeys } from "./passkeys.ts";
import { createSessions } from "./sessions.ts";
import { appServerSettings } from "./settings.ts";

const NAME = "app-server";
/** The Answer a request form (flows/windmill.yaml). */
const ANSWER_FORM = "f/foreman/answer_request";
const logger = createLogger(NAME);

let config;
try {
  config = readConfig(appServerSettings());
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
    passkeys: createPasskeys({
      store,
      origin: config.origin,
      androidOrigin:
        config.androidCertificate === ""
          ? null
          : androidOrigin(config.androidCertificate),
      now,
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

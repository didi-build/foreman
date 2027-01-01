// The service behind Foreman's app (ADR 0126). Its settings are in settings.ts. Calls to Google go
// through the egress proxy in HTTPS_PROXY, the chat's to a model through the one in MODEL_PROXY, and
// the start of a build through the one in WINDMILL_PROXY.
import pg from "pg";

import { readChatInstructions } from "../adapters/contracts-file/chat.ts";
import { readTeamGuide } from "../adapters/contracts-file/team-guide.ts";
import { createAppStore } from "../adapters/store-postgres/app-store.ts";
import { createChatStore } from "../adapters/store-postgres/chat-store.ts";
import { windmillBuildStart } from "../adapters/windmill/app-flows.ts";
import { windmillTargetOf } from "../adapters/windmill/client.ts";
import { appWorkspace } from "../core/app-workspace.ts";
import { ConfigError, readConfig } from "../service-kit/config.ts";
import { createLogger } from "../service-kit/logger.ts";
import { exitOnSignals, startService } from "../service-kit/server.ts";
import { createChatModel } from "./chat-model.ts";
import { createChat } from "./chat.ts";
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
const chatStore = createChatStore(pool);
const now = () => new Date();

const chat = createChat({
  store: chatStore,
  askModel: createChatModel({
    proxyUrl: config.modelProxy,
    readRoutingSettings: () => chatStore.readRoutingSettings(),
    logger,
  }),
  instructions: readChatInstructions(),
  readWorkspace: async () => {
    const at = now();
    return appWorkspace(await store.readRecords(at), at).workspace;
  },
  startBuilds: windmillBuildStart(config.windmillToken, windmillTargetOf(config)),
  now,
  logger,
});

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
    chat,
    readChat: (id) => chatStore.readChat(id),
    readDrawingPage: (messageId) => chatStore.readDrawingPage(messageId),
    teamGuide: readTeamGuide(),
    ownerAccountId: config.ownerAccountId,
    origin: config.origin,
    answerPage: `https://${config.windmillHost}/scripts/get/${ANSWER_FORM}?workspace=${encodeURIComponent(config.windmillWorkspace)}`,
    now,
    logger,
  }),
});
logger.info("listening", { port: service.port });

/** Picks up what Didi wrote before a restart, once the database is reachable. */
async function resumeChats(): Promise<void> {
  try {
    await chat.resume();
  } catch (error) {
    logger.warn("the conversations could not be picked up yet", {
      errorType: error instanceof Error ? error.name : typeof error,
    });
    setTimeout(() => void resumeChats(), 30_000).unref();
  }
}
void resumeChats();

exitOnSignals(
  {
    port: service.port,
    stop: () => {
      chat.stop();
      return service.stop().then(() => pool.end());
    },
  },
  logger,
);

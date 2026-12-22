// One turn of the chat on a model (ADR 0128, D-595). The route comes from the routing settings, as
// for an agent's run (ADR 0114), and the call goes through the service's own egress proxy, which
// adds the key. The request itself is the Messages API loop that QA, Triage and the Council run on:
// one form as the answer, checked, with one second try.
import Anthropic from "@anthropic-ai/sdk";

import type { ChatCall } from "../adapters/store-postgres/chat-store.ts";
import { runLoop, type MessagesClient } from "../agent-images/claude-api/loop.ts";
import {
  PLACEHOLDER_CREDENTIAL,
  type AnswerVia,
} from "../agent-images/shared/settings.ts";
import type { ChatFailure } from "../core/chat.ts";
import type { OutputSchema } from "../core/output-schema.ts";
import type { PersonaId } from "../core/personas.ts";
import {
  chooseRoute,
  parseOutputNeeds,
  type Route,
  type RoutingSettingValues,
} from "../core/routing.ts";
import type { Logger } from "../service-kit/logger.ts";

/** The chat's entry in the routing policy and the output needs. */
export const CHAT_TASK_TYPE = "chat";

interface ChatProvider {
  /** Its address behind the proxy, where the proxy serves it at `/<name>`. */
  upstream: string;
  /** How its endpoint takes a form (O-152). */
  answerVia: AnswerVia;
  takesCacheKey: boolean;
}

/** The providers the chat can run on. Both take Anthropic's Messages API. */
export const CHAT_PROVIDERS: Readonly<Record<string, ChatProvider>> = {
  anthropic: {
    upstream: "https://api.anthropic.com",
    answerVia: "schema",
    takesCacheKey: false,
  },
  deepinfra: {
    upstream: "https://api.deepinfra.com/anthropic",
    answerVia: "tool",
    takesCacheKey: true,
  },
};

/** The key's path for a provider. Only the egress proxy reads it. */
export const chatKeyPath = (provider: string): string =>
  `platform/app-server/models/${provider}`;

const MAX_MINUTES = 3;
const REQUEST_TIMEOUT_MS = 120_000;
/** Stops one turn that runs away. An ordinary one costs a few cents. */
const MAX_TURN_USD = 2;

export interface ChatQuestion {
  chatId: string;
  speaker: PersonaId;
  /** The same for every turn of a kind of conversation. */
  instructions: string;
  /** What the project's records say, for a thread. */
  records?: string;
  conversation: string;
  /** How things stand and who speaks now. */
  turn: string;
  form: OutputSchema;
  /** Why the form cannot be used, or null. */
  problemOf(answer: string): string | null;
}

export type ChatReply = { call: ChatCall | null } & (
  { answer: string } | { failure: ChatFailure }
);

export type AskModel = (question: ChatQuestion) => Promise<ChatReply>;

export interface ChatModelOptions {
  /** The egress proxy's address, or null when there is none. */
  proxyUrl: string | null;
  readRoutingSettings(): Promise<RoutingSettingValues>;
  logger: Logger;
  /** Tests pass a stand-in. */
  clientFor?: (baseURL: string) => MessagesClient;
}

const proxyClient = (baseURL: string): MessagesClient =>
  new Anthropic({
    // The egress proxy removes this and adds the real key.
    apiKey: PLACEHOLDER_CREDENTIAL,
    baseURL,
    maxRetries: 1,
    timeout: REQUEST_TIMEOUT_MS,
  });

/** The model the settings name for the chat, with the most it may write, or why there is none. */
function routeOf(
  settings: RoutingSettingValues,
): { route: Route; maxOutputTokens: number } | { problems: string[] } {
  const choice = chooseRoute({
    // The chat is planning, which is the Council's work (D-266). Only QA's role changes the choice.
    role: "council",
    taskType: CHAT_TASK_TYPE,
    earlierRuns: [],
    settings,
  });
  if (!choice.routed) {
    const { settingsProblems, rejected } = choice.noRoute;
    return {
      problems: [
        ...settingsProblems,
        ...rejected.flatMap(({ failed }) => failed.map(({ detail }) => detail)),
      ],
    };
  }
  const need = parseOutputNeeds(settings.outputNeeds, [])?.[CHAT_TASK_TYPE];
  return need === undefined
    ? { problems: ["the chat has no output need"] }
    : { route: choice.route, maxOutputTokens: need };
}

export function createChatModel(options: ChatModelOptions): AskModel {
  const { proxyUrl, readRoutingSettings, logger, clientFor = proxyClient } = options;

  return async (question) => {
    const { chatId, speaker } = question;
    const chosen = routeOf(await readRoutingSettings());
    const problems =
      "problems" in chosen
        ? chosen.problems
        : CHAT_PROVIDERS[chosen.route.provider] === undefined
          ? ["the chat cannot run on the provider its route names"]
          : proxyUrl === null
            ? ["the service has no way to a model yet"]
            : [];
    if ("problems" in chosen || problems.length > 0) {
      logger.warn("the chat has no model", { problems });
      return { failure: "no_model", call: null };
    }

    const { route, maxOutputTokens } = chosen;
    const provider = CHAT_PROVIDERS[route.provider]!;
    const { result } = await runLoop({
      client: clientFor(`${proxyUrl}/${route.provider}`),
      model: route.model,
      maxTurns: 2,
      maxUsd: MAX_TURN_USD,
      maxMinutes: MAX_MINUTES,
      price: route.price,
      serviceTier: route.tier,
      flexCapacityRetries: 0,
      maxOutputTokens,
      system: question.instructions,
      tools: [],
      ...(question.records === undefined ? {} : { context: question.records }),
      input: question.conversation,
      turn: question.turn,
      outputSchema: question.form,
      answerVia: provider.answerVia,
      ...(provider.takesCacheKey ? { promptCacheKey: chatId } : {}),
      checkAnswer: question.problemOf,
    });

    const call: ChatCall | null =
      result.turns === null || result.turns === 0 || result.tokens === null
        ? null
        : {
            persona: speaker,
            route,
            requests: result.turns,
            tokens: result.tokens,
            costUsd: result.costUsd ?? 0,
          };
    const problem =
      result.status === "success" ? question.problemOf(result.finalText) : null;
    if (result.status === "success" && problem === null)
      return { answer: result.finalText, call };

    const status = result.providerError?.status ?? null;
    const failure: ChatFailure =
      status === 401 || status === 403
        ? "refused"
        : call === null
          ? "unreachable"
          : "unusable";
    logger.warn("a chat turn failed", {
      chatId,
      speaker,
      failure,
      model: route.model,
      status,
      // Fixed phrases. Neither quotes what was said.
      problem: problem ?? result.errorText,
    });
    return { failure, call };
  };
}

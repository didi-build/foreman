// How a run of the weekly model test reaches a provider (ADR 0117, ADR 0141): the entry of the bot
// file its job runs on, or the chat's own (src/core/chat-run.ts). The jobs that fill in a form
// call a provider's Messages API, while the building ones call the API their coding runtime
// speaks, at another address with the same key. So those go through a route of their own on the
// test's egress proxy.
import { CHAT_PROVIDERS } from "../../core/chat-run.ts";
import { EVAL_BOTS, isBuildRole, type EvalRole } from "../../core/model-eval.ts";
import type { ModelProviderSetting } from "../agent-runtime/kubernetes/manifests.ts";
import type { BotFiles } from "./bot-files.ts";

export interface EvalRoute {
  /** Its name on the proxy, which serves it at `/<name>`. */
  name: string;
  upstream: string;
  credential: ModelProviderSetting["credential"];
  /** For a building job: the API its runtime speaks, and its path after the upstream. */
  api?: ModelProviderSetting["api"];
  /** For the other jobs: how the provider takes the answer and whether it takes a cache key. */
  answerVia: "schema" | "tool";
  takesCacheKey: boolean;
}

/** The route of a job on a provider, or null when the job cannot run there. */
export function evalRoute(
  role: EvalRole,
  provider: string,
  bots: BotFiles,
): EvalRoute | null {
  if (role === "chat") {
    const chat = CHAT_PROVIDERS[provider];
    return chat ? { name: provider, credential: "x-api-key", ...chat } : null;
  }
  const own = bots[EVAL_BOTS[role]].providers.find(({ name }) => name === provider);
  if (own === undefined) return null;
  const { upstream, credential, api, messagesApi } = own;
  return {
    name: isBuildRole(role) ? `${provider}-build` : provider,
    upstream,
    credential,
    ...(api ? { api } : {}),
    answerVia: messagesApi?.answer ?? "schema",
    takesCacheKey: messagesApi?.promptCacheKey ?? false,
  };
}

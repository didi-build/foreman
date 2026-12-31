// How a chat turn runs (ADR 0128, D-595): its task type, the providers it can run on and its limits.
// Data only. The app's service runs Didi's chat with it, and the weekly model test runs its chat
// cases with it (ADR 0141), so both ask a model in the same way.

/** The chat's entry in the routing policy and the output needs. */
export const CHAT_TASK_TYPE = "chat";

export interface ChatProvider {
  /** Its address behind the proxy, where the proxy serves it at `/<name>`. */
  upstream: string;
  /** How its endpoint takes a form (O-152). */
  answerVia: "schema" | "tool";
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

/** One turn: the answer and one second try. The dollar limit stops one that runs away. */
export const CHAT_LIMITS = { maxTurns: 2, maxMinutes: 3, maxUsd: 2 } as const;

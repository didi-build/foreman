// What a run's served model requests used, as its egress proxy counts it (D-619). The agent image
// reports its own use in its result line, but a run that is cut off, by its deadline or for lack
// of memory, prints none, and its use was lost. Every model request passes the proxy, so the
// proxy adds up the `usage` of each served answer (./tier-reader.ts) and logs the run's total as
// one fixed line after each one. The Kubernetes runtime adapter reads the newest such line only
// when the agent reported no tokens. The line's format and its parser live here together, so the
// two cannot drift apart. The line holds counts only: never a body, a header value or a credential.
import { newestLine, isCount, isObject } from "./log-lines.ts";

/** Token counts, split as `runs.tokens` splits them (D-185). */
export interface UsedTokens {
  uncachedInput: number;
  cachedInput: number;
  cacheWriteInput: number;
  output: number;
}

/** A run's served requests, those whose use could not be read included, and their tokens. */
export interface ServedUse extends UsedTokens {
  requests: number;
}

/** The message of the use line. */
export const SERVED_USE_MESSAGE = "served use";
const TOKEN_KEYS = [
  "uncachedInput",
  "cachedInput",
  "cacheWriteInput",
  "output",
] as const;
const KEYS = ["requests", ...TOKEN_KEYS] as const;

export function emptyUse(): ServedUse {
  return {
    requests: 0,
    uncachedInput: 0,
    cachedInput: 0,
    cacheWriteInput: 0,
    output: 0,
  };
}

/** The use after one more served request; null when its answer named no use. */
export function addUse(use: ServedUse, tokens: UsedTokens | null): ServedUse {
  const next = { ...use, requests: use.requests + 1 };
  if (tokens !== null) for (const key of TOKEN_KEYS) next[key] += tokens[key];
  return next;
}

/** The fields of the use line, a copy of the counts and nothing else. */
export function servedUseFields(use: ServedUse): { servedUse: ServedUse } {
  return { servedUse: { ...use } };
}

/**
 * One answer's `usage`, merged into what its earlier events gave: a stream may give its input
 * first and its output last, and each count it repeats is the total so far, so the newest wins.
 * Two shapes are read: OpenAI's, whose `prompt_tokens` include the cached ones, and Anthropic's,
 * whose `input_tokens` do not. A value that is neither leaves the earlier counts as they are.
 */
export function mergeUsage(
  earlier: UsedTokens | null,
  usage: unknown,
): UsedTokens | null {
  if (!isObject(usage)) return earlier;
  const base = earlier ?? {
    uncachedInput: 0,
    cachedInput: 0,
    cacheWriteInput: 0,
    output: 0,
  };
  const { prompt_tokens: prompt, completion_tokens: completion } = usage;
  if (isCount(prompt) && isCount(completion)) {
    const details = usage.prompt_tokens_details;
    const named = isObject(details) ? details.cached_tokens : undefined;
    const cached = isCount(named) ? Math.min(named, prompt) : 0;
    return {
      ...base,
      uncachedInput: prompt - cached,
      cachedInput: cached,
      output: completion,
    };
  }
  const input = usage.input_tokens;
  const output = usage.output_tokens;
  if (!isCount(input) && !isCount(output)) return earlier;
  const read = usage.cache_read_input_tokens;
  const written = usage.cache_creation_input_tokens;
  return {
    uncachedInput: isCount(input) ? input : base.uncachedInput,
    cachedInput: isCount(read) ? read : base.cachedInput,
    cacheWriteInput: isCount(written) ? written : base.cacheWriteInput,
    output: isCount(output) ? output : base.output,
  };
}

/**
 * The use from the newest use line of a proxy's log, or null: with no such line, or when the
 * newest is not well formed (never an older line instead). Never throws.
 */
export function parseServedUseLog(log: string | null, runId: string): ServedUse | null {
  const counts = newestLine(log, SERVED_USE_MESSAGE, runId)?.servedUse;
  if (!isObject(counts) || Object.keys(counts).length !== KEYS.length) return null;
  const use = emptyUse();
  for (const key of KEYS) {
    const count = counts[key];
    if (!isCount(count)) return null;
    use[key] = count;
  }
  return use;
}

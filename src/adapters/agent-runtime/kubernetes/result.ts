// Reading how a run ended (ADR 0106 sections 4 and 6, ADR 0107). The agent image prints one JSON
// object as its last line of output: its result. This file defines that shape, parses it
// without ever throwing, and maps the Job's state and the result to a `runs.outcome`.
import {
  readDiscussionRecord,
  type DiscussionRecord,
} from "../../../core/discussion-record.ts";
import type { RunTokens } from "../../../core/runs.ts";
import type {
  ServedTier,
  ServiceTier,
  UsageExhaustedCause,
} from "../../../core/store.ts";
import {
  CEILING_MESSAGE,
  REJECTED_CEILING_MESSAGE,
} from "../../../egress-proxy/proxy.ts";
import type { ServedUse } from "../../../egress-proxy/served-use.ts";
import { isFlexCapacityRejection } from "../../../agent-images/shared/provider-error.ts";
import { runFailure } from "../run-failure.ts";
import type { AgentRunResult } from "../runtime.ts";
import type { JobStatus } from "./objects.ts";
import type { PodEnd } from "./pod-end.ts";

// Where a Job is lives in its own small file, which the run watcher's image copies (D-330).
export { jobState, type JobState } from "./job-state.ts";

/**
 * What an agent image prints as its last line (version 1). The image's wrapper maps its
 * runtime's own output (for Claude Code, `--output-format json`) into it.
 *
 * ```json
 * { "foremanResult": 1, "status": "success", "finalText": "...", "turns": 3, "costUsd": 0.02,
 *   "tokens": { "uncachedInput": 10, "cachedInput": 900, "cacheWriteInput": 50, "output": 120 },
 *   "structured": { "verdict": "pass" },
 *   "errorText": "...", "providerError": { "status": 429, "type": "rate_limit_error",
 *   "message": "...", "retryAfterSeconds": 30 },
 *   "serviceTierServed": "flex", "capacityRetries": 1, "capacityWaitSeconds": 30,
 *   "firstTokenMs": 900 }
 * ```
 *
 * `status` is `success`, `error`, `max_turns` (the runtime's turn cap), `max_budget` (its
 * dollar cap) or `needs_decision`: a builder stopped because the item needs a product decision or
 * a new feature, with `structured` `{"stopped": "needs_decision", "reason": "..."}` (D-237, O-63). `providerError` is the model provider's last error response, if the run ended on
 * one. Every field but `foremanResult` and `status` may be missing. The last four are what the
 * runtime measured about the route (ADR 0114 sections 2, 8 and 9), each only where it can: the
 * tier the provider's responses reported (one tier, or `mixed`), the Flex capacity rejections it
 * retried and the whole seconds it waited on them, and the time to the first output token.
 *
 * A Council run that was a discussion (ADR 0119 slice 6, D-488) adds `discussion`, its record
 * beside the chair's answer in `structured`: the chair, the cast, each view, each pull-in and each
 * refused one, within the bounds `readDiscussionRecord` checks (../../../core/discussion-record.ts).
 * A line whose record is not exactly that shape is no result at all.
 */
export interface AgentResult {
  status: "success" | "error" | "max_turns" | "max_budget" | "needs_decision";
  finalText: string;
  structured?: unknown;
  discussion?: DiscussionRecord;
  turns: number | null;
  costUsd: number | null;
  tokens: RunTokens | null;
  errorText: string;
  providerError: ProviderError | null;
  serviceTierServed?: ServedTier;
  capacityRetries?: number;
  capacityWaitSeconds?: number;
  firstTokenMs?: number;
}

export interface ProviderError {
  status: number | null;
  type: string;
  message: string;
  retryAfterSeconds: number | null;
}

const STATUSES = new Set([
  "success",
  "error",
  "max_turns",
  "max_budget",
  "needs_decision",
]);
const SERVED_TIERS: readonly ServedTier[] = ["standard", "flex", "priority", "mixed"];
const MAX_FINAL_TEXT = 64 * 1024;
const MAX_ERROR_TEXT = 4 * 1024;

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isAmount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): string =>
  typeof value === "string" ? value.slice(0, max) : "";

/** The longest reason a `needs_decision` result may give; the OpenCode image checks the same. */
export const NEEDS_DECISION_MAX_REASON = 1000;

/**
 * The stop of a `needs_decision` result's `structured`: its reason, and whether the builder
 * reported the work already done (`stopped` `already_done`, D-308, O-97). Null when it is not
 * that shape.
 */
export function readStop(
  structured: unknown,
): { reason: string; alreadyDone: boolean } | null {
  if (!isObject(structured)) return null;
  const keys = Object.keys(structured);
  if (
    keys.length !== 2 ||
    (structured.stopped !== "needs_decision" && structured.stopped !== "already_done")
  )
    return null;
  const reason = structured.reason;
  if (typeof reason !== "string") return null;
  const trimmed = reason.trim();
  return trimmed !== "" && trimmed.length <= NEEDS_DECISION_MAX_REASON
    ? { reason: trimmed, alreadyDone: structured.stopped === "already_done" }
    : null;
}

/** The reason of a `needs_decision` result's `structured`, or null when it is not that shape. */
export function needsDecisionReason(structured: unknown): string | null {
  return readStop(structured)?.reason ?? null;
}
function tokens(value: unknown): RunTokens | null {
  if (!isObject(value)) return null;
  const { uncachedInput, cachedInput, cacheWriteInput, output } = value;
  if (!isCount(uncachedInput) || !isCount(cachedInput) || !isCount(output)) return null;
  return {
    uncachedInput,
    cachedInput,
    output,
    ...(isCount(cacheWriteInput) ? { cacheWriteInput } : {}),
  };
}

function providerError(value: unknown): ProviderError | null {
  if (!isObject(value)) return null;
  const status = isCount(value.status) && value.status <= 999 ? value.status : null;
  return {
    status,
    type: text(value.type, 64),
    message: text(value.message, MAX_ERROR_TEXT),
    retryAfterSeconds: isCount(value.retryAfterSeconds)
      ? value.retryAfterSeconds
      : null,
  };
}

/**
 * The agent's result from its log, or null if there is none. The last line that is a version 1
 * result counts. Never throws: bad output is a null, which the runner records as `fail`.
 */
export function parseAgentResult(log: string | null): AgentResult | null {
  if (!log) return null;
  const lines = log.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = (lines[i] as string).trim();
    if (!line.startsWith("{")) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(value) || value.foremanResult !== 1) continue;
    if (typeof value.status !== "string" || !STATUSES.has(value.status)) return null;
    const discussion =
      value.discussion === undefined
        ? undefined
        : readDiscussionRecord(value.discussion);
    if (discussion === null) return null;
    return {
      status: value.status as AgentResult["status"],
      finalText: text(value.finalText, MAX_FINAL_TEXT),
      ...(value.structured === undefined ? {} : { structured: value.structured }),
      ...(discussion === undefined ? {} : { discussion }),
      turns: isCount(value.turns) ? value.turns : null,
      costUsd: isAmount(value.costUsd) ? value.costUsd : null,
      tokens: tokens(value.tokens),
      errorText: text(value.errorText, MAX_ERROR_TEXT),
      providerError: providerError(value.providerError),
      ...(SERVED_TIERS.includes(value.serviceTierServed as ServedTier)
        ? { serviceTierServed: value.serviceTierServed as ServedTier }
        : {}),
      ...(isCount(value.capacityRetries)
        ? { capacityRetries: value.capacityRetries }
        : {}),
      ...(isCount(value.capacityWaitSeconds)
        ? { capacityWaitSeconds: value.capacityWaitSeconds }
        : {}),
      ...(isCount(value.firstTokenMs) ? { firstTokenMs: value.firstTokenMs } : {}),
    };
  }
  return null;
}

/** The run's minutes from the Job's own times, or null. */
export function jobMinutes(job: JobStatus | null): number | null {
  const start = Date.parse(job?.status?.startTime ?? "");
  const end = Date.parse(job?.status?.completionTime ?? "");
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return Math.round(((end - start) / 60_000) * 100) / 100;
}

/**
 * A provider rate-limit, capacity or out-of-credit error, as Anthropic and OpenAI-style APIs
 * report them. A 429 is a rate limit unless the route asked for Flex and the error is an
 * overload, which is capacity (ADR 0114 section 9). Anything else is not `usage_exhausted`.
 */
export function usageCause(
  error: ProviderError | null,
  tier: ServiceTier = "standard",
): UsageExhaustedCause | null {
  if (error === null) return null;
  if (isFlexCapacityRejection(tier, error)) return "capacity";
  if (error.status === 429 || error.type === "rate_limit_error") return "rate_limit";
  if (
    error.status === 529 ||
    error.status === 503 ||
    error.type === "overloaded_error"
  ) {
    return "capacity";
  }
  if (error.status === 402 || error.type === "billing_error") return "out_of_credit";
  return null;
}

/**
 * The run's end from its Job and its result (ADR 0106 section 6):
 * the deadline is `timeout` whatever the output says; the runtime's turn or dollar cap, or either
 * of the proxy's ceiling messages, is `budget_exceeded`; a provider rate-limit, capacity or
 * credit error is `usage_exhausted`, with the route's requested tier telling a Flex capacity
 * rejection from a rate limit; success needs both a Complete Job and a `success` result; a
 * Complete Job with a well-formed `needs_decision` result is `success` with detail
 * `needs_decision` and its reason (O-63); anything else, bad output included, is `fail`. What the runtime measured about the route is passed on.
 */
function mapOutcome(
  state: "complete" | "deadline" | "failed",
  job: JobStatus | null,
  result: AgentResult | null,
  model: string,
  tier: ServiceTier = "standard",
): AgentRunResult {
  const base = {
    finalText: result?.finalText ?? "",
    ...(result?.structured === undefined ? {} : { structured: result.structured }),
    ...(result?.discussion === undefined ? {} : { discussion: result.discussion }),
    turns: result?.turns ?? null,
    costUsd: result?.costUsd ?? null,
    minutes: jobMinutes(job),
    tokens: result?.tokens ?? null,
    model,
    ...measured(result),
  };
  if (state === "deadline")
    return { ...base, outcome: "timeout", detail: "deadline_exceeded" };
  if (result === null) return { ...base, outcome: "fail", detail: "bad_output" };
  if (state === "complete" && result.status === "success") {
    return { ...base, outcome: "success", detail: "success" };
  }
  if (state === "complete" && result.status === "needs_decision") {
    // The run ended as its instructions say; the runner asks for the escalation (O-63). A
    // reason of the wrong shape is bad output.
    const stop = readStop(result.structured);
    return stop === null
      ? { ...base, outcome: "fail", detail: "bad_output" }
      : {
          ...base,
          outcome: "success",
          detail: "needs_decision",
          needsDecision: {
            reason: stop.reason,
            ...(stop.alreadyDone ? { alreadyDone: true as const } : {}),
          },
        };
  }
  if (result.status === "max_turns" || result.status === "max_budget") {
    return { ...base, outcome: "budget_exceeded", detail: result.status };
  }
  const said = (message: string) =>
    result.errorText.includes(message) ||
    (result.providerError?.message ?? "").includes(message);
  if (said(CEILING_MESSAGE)) {
    return { ...base, outcome: "budget_exceeded", detail: "proxy_ceiling" };
  }
  if (said(REJECTED_CEILING_MESSAGE)) {
    return { ...base, outcome: "budget_exceeded", detail: "proxy_rejected_ceiling" };
  }
  const cause = usageCause(result.providerError, tier);
  if (cause !== null) {
    const retryAfter = result.providerError?.retryAfterSeconds;
    return {
      ...base,
      outcome: "usage_exhausted",
      detail: cause,
      usageExhaustedCause: cause,
      ...(retryAfter === null || retryAfter === undefined
        ? {}
        : { retryAfterSeconds: retryAfter }),
    };
  }
  return {
    ...base,
    outcome: "fail",
    detail: state === "complete" ? "agent_error" : "job_failed",
  };
}

/**
 * How a run ended (`mapOutcome` above), and for a run that did not succeed, what can be kept of
 * its cause: the provider's status and error type, and the agent's error only when it is one of
 * the images' fixed sentences (D-385, ../run-failure.ts). A run that left no result line is
 * `bad_output` with nothing of the agent to keep: then its pod's end reason and exit code, when
 * the runtime read them (D-415, ./pod-end.ts).
 */
export function mapRunEnd(
  state: "complete" | "deadline" | "failed",
  job: JobStatus | null,
  result: AgentResult | null,
  model: string,
  tier: ServiceTier = "standard",
  pod: PodEnd | null = null,
): AgentRunResult {
  const mapped = mapOutcome(state, job, result, model, tier);
  if (mapped.outcome === "success") return mapped;
  if (result === null) {
    return mapped.detail === "bad_output" && pod !== null
      ? { ...mapped, failure: { ...pod } }
      : mapped;
  }
  const failure = runFailure(result.errorText, result.providerError);
  return Object.keys(failure).length === 0 ? mapped : { ...mapped, failure };
}

/**
 * The run's end with the tier its egress proxy counted (D-423, O-151), only when the agent's
 * result reported none: a tier the agent image reported itself is never replaced, and a null
 * (no request named a tier, or no tally could be read) leaves the end as it is, priced at
 * Standard.
 */
export function withProxyServedTier(
  end: AgentRunResult,
  proxyTier: ServedTier | null,
): AgentRunResult {
  if (end.serviceTierServed !== undefined || proxyTier === null) return end;
  return { ...end, serviceTierServed: proxyTier };
}

/**
 * The run's end with the use its egress proxy counted (D-619), only when the agent reported no
 * tokens: a run cut off at its deadline or for lack of memory prints no result line. A served
 * request counts as a turn. The agent's own dollar figure stays absent; the core prices the tokens.
 */
export function withProxyServedUse(
  end: AgentRunResult,
  use: ServedUse | null,
): AgentRunResult {
  if (end.tokens !== null || use === null || use.requests === 0) return end;
  const { requests, ...tokens } = use;
  return { ...end, turns: end.turns ?? requests, tokens };
}

/** The route measurements of a result, only those it has. */
function measured(result: AgentResult | null): Partial<AgentRunResult> {
  if (result === null) return {};
  const fields: Partial<AgentRunResult> = {};
  if (result.serviceTierServed !== undefined)
    fields.serviceTierServed = result.serviceTierServed;
  if (result.capacityRetries !== undefined)
    fields.capacityRetries = result.capacityRetries;
  if (result.capacityWaitSeconds !== undefined)
    fields.capacityWaitSeconds = result.capacityWaitSeconds;
  if (result.firstTokenMs !== undefined) fields.firstTokenMs = result.firstTokenMs;
  return fields;
}

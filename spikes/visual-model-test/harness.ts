// The model test for the visual comparison (D-242, D-249, docs/costs.md section 7). It sends each
// synthetic pair (./pairs.ts) through the same input builder the runner uses
// (src/core/visual-comparison.ts: `locatedPair`, `visualTaskInput`), with QA's real `qa:visual`
// instructions and answer schema from contracts/bots/qa.yaml and the Messages API image's fixed
// frame, to a model adapter, three times, and scores the answers with the runner's own check
// (`readVisualAnswer`): false-pass rate, false-fail rate, consistency over the runs, the
// cannot_tell rate and unusable answers.
//
// Each run is what a `qa:visual` run in the Messages API image would do (D-524): the answer is
// checked as the image checks it (`visualAnswerProblem`), and one the runner would refuse goes
// back once in the same conversation with the rule it broke (`retrySentence`, D-517). Each call
// may write up to the output need planned for `qa:visual` (16,000 tokens). The record keeps
// failed calls apart from unusable answers, how often a second try was needed and which rules
// were broken (fixed sentences naming a field or a limit, never a value), and the tokens used.
//
// The adapters: fakes for tests and a dry run, and two real ones (Anthropic's Messages API, and
// an OpenAI-compatible chat endpoint such as DeepInfra's). A real adapter is built only with the
// explicit `--real` flag and an API key in `VISUAL_TEST_API_KEY` (`selectModel`); without both it
// refuses. The key is never printed: the record is redacted, and errors name a status only.
// Behind an HTTPS proxy a real run also needs NODE_USE_ENV_PROXY=1, without which Node's fetch
// ignores the proxy and every call fails. Running it for real is Didi's credential gate.
import Anthropic from "@anthropic-ai/sdk";

import { pngCodec } from "../../src/adapters/screenshots/png.ts";
import { readBotFiles } from "../../src/adapters/contracts-file/bot-files.ts";
import { firstMessage, retrySentence } from "../../src/agent-images/claude-api/loop.ts";
import { fencedInput, systemText } from "../../src/agent-images/claude-api/prompts.ts";
import {
  cleanVisualAnswer,
  visualAnswerProblem,
} from "../../src/agent-images/claude-api/visual-comparison-answer.ts";
import type { OutputSchema } from "../../src/core/output-schema.ts";
import {
  locatedPair,
  readVisualAnswer,
  specSection,
  VISUAL_SCHEMA,
  VISUAL_TASK_TYPE,
  visualPairsFromLabels,
  visualTaskInput,
  type ComponentResult,
} from "../../src/core/visual-comparison.ts";
import { syntheticPairs, type SyntheticPair } from "./pairs.ts";

export interface TaskImageData {
  label: string;
  mediaType: "image/png";
  data: string;
}

/** What one model call gets: the same pieces a `qa:visual` run's task file holds. */
export interface VisualModelRequest {
  system: string;
  input: string;
  images: TaskImageData[];
  schema: OutputSchema;
}

/** The tokens one call used, as the provider reported them. */
export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  /** The part of the output spent reasoning, when the provider reports it. */
  reasoningTokens?: number;
}

/** What one call gives back: the final text as the model wrote it. */
export interface ModelReply {
  text: string;
  usage?: ModelUsage;
  /** The call stopped at the output cap. */
  atOutputCap?: boolean;
}

/** A second try: the first answer's text and the rule it broke (D-517, D-524). */
export interface SecondTry {
  previous: string;
  problem: string;
}

export interface VisualModel {
  /** For the record: the adapter and the model id. Never a key. */
  name: string;
  /**
   * One call. With `retry`, the same conversation goes on with the first answer and then the
   * rule it broke, as the image's second try does. Throws a `ModelCallError` on a failed call.
   */
  answer(request: VisualModelRequest, retry?: SecondTry): Promise<ModelReply>;
}

/** A failed call. Its message names a status or a timeout, never a key or a reply. */
export class ModelCallError extends Error {}

/**
 * The output cap of each call: the output need planned for `qa:visual` (D-524), so the test gives
 * a model the room a run would give it.
 */
export const MAX_OUTPUT_TOKENS = 16000;

/** Each call's time limit. A call past it counts as failed, so one runaway answer cannot hold up the test. */
export const CALL_TIMEOUT_MS = 120_000;

const COMPONENT = "status-button";
const VARIANT = "Default";
const NODE = {
  id: "00000000-0000-4000-8000-000000000001",
  title: "Synthetic status button",
};
const HEAD = "0".repeat(40);
const OPTION = { name: "a", commitSha: "1".repeat(40) };

/** QA's instructions and answer schema for `qa:visual`, from the real bot file. */
export function visualBotParts(): { instructions: string; schema: OutputSchema } {
  const qa = readBotFiles().qa;
  const instructions = qa.taskInstructions?.[VISUAL_TASK_TYPE];
  const schema = qa.outputSchemas?.[VISUAL_SCHEMA];
  if (!instructions || !schema) throw new Error("qa.yaml has no qa:visual parts");
  return { instructions, schema };
}

/** The request for one synthetic pair, built exactly as the runner builds a run's task. */
export function requestFor(pair: SyntheticPair): VisualModelRequest {
  const { instructions, schema } = visualBotParts();
  const visual = locatedPair(
    COMPONENT,
    VARIANT,
    pair.optionPage,
    pair.region,
    pair.built,
    specSection(pair.spec, COMPONENT),
  );
  const { input, images } = visualTaskInput(
    NODE,
    { ready: true, headSha: HEAD, option: OPTION, pairs: [visual] },
    pngCodec,
  );
  return {
    system: systemText("qa", instructions, true),
    input: fencedInput(input),
    images: images.map((i) => ({
      label: i.label,
      mediaType: "image/png",
      data: Buffer.from(i.png).toString("base64"),
    })),
    schema,
  };
}

export type RunAnswer = ComponentResult | "unusable" | "call_failed";

export interface PairScore {
  id: string;
  planted: SyntheticPair["planted"];
  note: string;
  answers: RunAnswer[];
  /** Every run gave the same usable result. */
  consistent: boolean;
  /** Runs whose first answer went back for the second try. */
  secondTries: number;
}

export interface ModelTestRecord {
  model: string;
  pairs: number;
  runsPerPair: number;
  /** Planted runs answered `match`, over all planted runs. The first rank. */
  falsePassRate: number;
  /** Identical runs answered `differs`, over all identical runs. The second rank. */
  falseFailRate: number;
  /** Pairs whose runs all gave the same usable result. The third rank. */
  consistency: number;
  cannotTellRate: number;
  /** Runs whose answer the runner would still refuse after the second try, over all runs. */
  unusableRate: number;
  /** Runs with a failed call (an error status, a timeout, no connection), over all runs. */
  callFailedRate: number;
  /** Runs whose first answer went back for the second try, over all runs. */
  secondTryRate: number;
  /** The rules broken, with how often: by first answers, and by second answers. */
  problems: {
    firstAnswers: Record<string, number>;
    secondAnswers: Record<string, number>;
  };
  /** How the failed calls failed, with how often. */
  callFailures: Record<string, number>;
  /** Every call's tokens added up, and the calls that stopped at the output cap. */
  usage: {
    calls: number;
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    callsAtOutputCap: number;
  };
  results: PairScore[];
}

const rate = (count: number, of: number): number =>
  of === 0 ? 0 : Math.round((count / of) * 1000) / 1000;

const count = (tally: Record<string, number>, key: string) => {
  tally[key] = (tally[key] ?? 0) + 1;
};

const isResult = (answer: RunAnswer | undefined): answer is ComponentResult =>
  answer !== undefined && answer !== "unusable" && answer !== "call_failed";

/**
 * Sends every pair `runs` times and scores the answers with the runner's own check. Each run is a
 * `qa:visual` run's conversation: an answer the image's check refuses goes back once with the rule
 * it broke, and the second answer is the one scored.
 */
export async function runModelTest(
  model: VisualModel,
  options: { runs?: number; pairs?: SyntheticPair[] } = {},
): Promise<ModelTestRecord> {
  const runs = options.runs ?? 3;
  const pairs = options.pairs ?? syntheticPairs();
  const results: PairScore[] = [];
  const problems = { firstAnswers: {}, secondAnswers: {} };
  const callFailures: Record<string, number> = {};
  const usage = {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    callsAtOutputCap: 0,
  };
  /** One call, its tokens added up; the reply, or null when the call failed. */
  const call = async (
    request: VisualModelRequest,
    retry?: SecondTry,
  ): Promise<ModelReply | null> => {
    usage.calls += 1;
    try {
      const reply = await model.answer(request, retry);
      usage.inputTokens += reply.usage?.inputTokens ?? 0;
      usage.outputTokens += reply.usage?.outputTokens ?? 0;
      usage.reasoningTokens += reply.usage?.reasoningTokens ?? 0;
      if (reply.atOutputCap) usage.callsAtOutputCap += 1;
      return reply;
    } catch (error) {
      count(
        callFailures,
        error instanceof ModelCallError ? error.message : "the model call failed",
      );
      return null;
    }
  };
  for (const pair of pairs) {
    const request = requestFor(pair);
    const compared = visualPairsFromLabels(request.images.map((i) => i.label));
    const problem = (text: string) =>
      visualAnswerProblem(text, {
        secrets: [],
        schema: request.schema,
        images: request.images,
      });
    const answers: RunAnswer[] = [];
    let secondTries = 0;
    for (let n = 0; n < runs; n++) {
      let reply = await call(request);
      if (!reply) {
        answers.push("call_failed");
        continue;
      }
      const first = problem(reply.text);
      if (first !== null) {
        count(problems.firstAnswers, first);
        secondTries += 1;
        reply = await call(request, { previous: reply.text, problem: first });
        if (!reply) {
          answers.push("call_failed");
          continue;
        }
        const second = problem(reply.text);
        if (second !== null) {
          count(problems.secondAnswers, second);
          answers.push("unusable");
          continue;
        }
      }
      const cleaned = cleanVisualAnswer(reply.text, []);
      const read =
        "structured" in cleaned ? readVisualAnswer(cleaned.structured, compared) : null;
      answers.push(
        read && "answer" in read
          ? (read.answer.components[0]?.result ?? "unusable")
          : "unusable",
      );
    }
    results.push({
      id: pair.id,
      planted: pair.planted,
      note: pair.note,
      answers,
      consistent: isResult(answers[0]) && answers.every((a) => a === answers[0]),
      secondTries,
    });
  }
  const all = results.flatMap((r) => r.answers);
  const planted = results.filter((r) => r.planted !== null).flatMap((r) => r.answers);
  const identical = results.filter((r) => r.planted === null).flatMap((r) => r.answers);
  return {
    model: model.name,
    pairs: results.length,
    runsPerPair: runs,
    falsePassRate: rate(planted.filter((a) => a === "match").length, planted.length),
    falseFailRate: rate(
      identical.filter((a) => a === "differs").length,
      identical.length,
    ),
    consistency: rate(results.filter((r) => r.consistent).length, results.length),
    cannotTellRate: rate(all.filter((a) => a === "cannot_tell").length, all.length),
    unusableRate: rate(all.filter((a) => a === "unusable").length, all.length),
    callFailedRate: rate(all.filter((a) => a === "call_failed").length, all.length),
    secondTryRate: rate(
      results.reduce((sum, r) => sum + r.secondTries, 0),
      all.length,
    ),
    problems,
    callFailures,
    usage,
    results,
  };
}

// ---- Fake adapters ------------------------------------------------------------------------------

const oneAnswer = (result: ComponentResult) => ({
  components: [
    {
      component: COMPONENT,
      variant: VARIANT,
      result,
      findings: result === "match" ? [] : [{ what: "A fake finding.", specLine: "" }],
    },
  ],
});

/** Answers from the runner's pixel summary alone: `match` exactly when no pixel changed. */
export function pixelOracleModel(): VisualModel {
  return {
    name: "fake:pixel-oracle",
    answer: async (request) => ({
      text: JSON.stringify(
        oneAnswer(
          request.input.includes("found no changed pixels") ? "match" : "differs",
        ),
      ),
    }),
  };
}

/** Always answers the same: a model that never looks. */
export function constantModel(result: ComponentResult): VisualModel {
  return {
    name: `fake:always-${result}`,
    answer: async () => ({ text: JSON.stringify(oneAnswer(result)) }),
  };
}

/**
 * Answers from a fixed list in turn, for tests of the scoring: a string is the text as written,
 * an Error is a failed call, anything else is written as JSON. Each reply reports `usage`. The
 * second tries it was given are kept, in call order, in `retries`.
 */
export function scriptedModel(
  answers: unknown[],
  usage?: ModelUsage,
): VisualModel & { retries: (SecondTry | undefined)[] } {
  let i = 0;
  const retries: (SecondTry | undefined)[] = [];
  return {
    name: "fake:scripted",
    retries,
    answer: async (_request, retry) => {
      retries.push(retry);
      const next = answers[i % answers.length];
      i += 1;
      if (next instanceof Error) throw next;
      const text = typeof next === "string" ? next : JSON.stringify(next);
      return usage ? { text, usage } : { text };
    },
  };
}

// ---- Real adapters, behind the flag and the key -------------------------------------------------

export const API_KEY_ENV = "VISUAL_TEST_API_KEY";
export const BASE_URL_ENV = "VISUAL_TEST_BASE_URL";

/** Anthropic's Messages API, with the same multi-image first message as the image's loop. */
export function anthropicModel(options: {
  apiKey: string;
  model: string;
  baseUrl?: string;
}): VisualModel {
  const client = new Anthropic({
    apiKey: options.apiKey,
    maxRetries: 0,
    timeout: CALL_TIMEOUT_MS,
    ...(options.baseUrl ? { baseURL: options.baseUrl } : {}),
  });
  return {
    name: `anthropic:${options.model}`,
    async answer(request, retry) {
      // The second try as the image's loop sends it with structured outputs: the first answer,
      // then the rule it broke as the next user message.
      const messages: Anthropic.MessageParam[] = [
        { role: "user", content: firstMessage(request) },
        ...(retry
          ? [
              { role: "assistant" as const, content: retry.previous },
              { role: "user" as const, content: retrySentence(retry.problem) },
            ]
          : []),
      ];
      let message: Anthropic.Message;
      try {
        message = await client.messages.create({
          model: options.model,
          max_tokens: MAX_OUTPUT_TOKENS,
          system: request.system,
          messages,
          output_config: { format: { type: "json_schema", schema: request.schema } },
        });
      } catch (error) {
        if (error instanceof Anthropic.APIConnectionTimeoutError)
          throw new ModelCallError("the model call timed out");
        const status = error instanceof Anthropic.APIError ? error.status : undefined;
        throw new ModelCallError(
          `the model call failed${status ? ` with status ${status}` : ""}`,
        );
      }
      return {
        text: message.content
          .flatMap((b) => (b.type === "text" ? [b.text] : []))
          .join(""),
        usage: {
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
        },
        atOutputCap: message.stop_reason === "max_tokens",
      };
    },
  };
}

interface OpenAiReply {
  choices?: { message?: { content?: string | null }; finish_reason?: string }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
  };
}

/** An OpenAI-compatible chat endpoint (DeepInfra's, docs/costs.md section 7), images as data URLs. */
export function openAiCompatibleModel(options: {
  apiKey: string;
  model: string;
  baseUrl: string;
  fetchImpl?: typeof fetch;
}): VisualModel {
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    name: `openai-compatible:${options.model}`,
    async answer(request, retry) {
      let response: Response;
      try {
        response = await fetchImpl(
          `${options.baseUrl.replace(/\/$/, "")}/chat/completions`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${options.apiKey}`,
            },
            signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
            body: JSON.stringify({
              model: options.model,
              max_tokens: MAX_OUTPUT_TOKENS,
              messages: [
                { role: "system", content: request.system },
                {
                  role: "user",
                  content: [
                    { type: "text", text: request.input },
                    ...request.images.flatMap((i) => [
                      { type: "text", text: i.label },
                      {
                        type: "image_url",
                        image_url: { url: `data:${i.mediaType};base64,${i.data}` },
                      },
                    ]),
                  ],
                },
                // The second try, as the image sends it: the first answer, then the rule it broke.
                ...(retry
                  ? [
                      { role: "assistant", content: retry.previous },
                      { role: "user", content: retrySentence(retry.problem) },
                    ]
                  : []),
              ],
              response_format: {
                type: "json_schema",
                json_schema: { name: "visual", strict: true, schema: request.schema },
              },
            }),
          },
        );
      } catch (error) {
        throw new ModelCallError(
          error instanceof DOMException && error.name === "TimeoutError"
            ? "the model call timed out"
            : "the model call failed",
        );
      }
      if (!response.ok)
        throw new ModelCallError(
          `the model call failed with status ${response.status}`,
        );
      let body: OpenAiReply;
      try {
        body = (await response.json()) as OpenAiReply;
      } catch {
        throw new ModelCallError("the provider's reply is not JSON");
      }
      const choice = body.choices?.[0];
      return {
        text: choice?.message?.content ?? "",
        ...(body.usage
          ? {
              usage: {
                inputTokens: body.usage.prompt_tokens ?? 0,
                outputTokens: body.usage.completion_tokens ?? 0,
                reasoningTokens:
                  body.usage.completion_tokens_details?.reasoning_tokens ?? 0,
              },
            }
          : {}),
        atOutputCap: choice?.finish_reason === "length",
      };
    },
  };
}

export type ModelChoice =
  | { model: VisualModel; real: boolean; secrets: string[] }
  | { refused: string; exitCode: 2 | 3 };

/**
 * The adapter the command line asks for. Without `--real` it is the pixel-oracle fake. With
 * `--real` it needs `--model <id>` and the key in `VISUAL_TEST_API_KEY`, for `--api openai` the
 * endpoint in `VISUAL_TEST_BASE_URL`, and behind an HTTPS proxy `NODE_USE_ENV_PROXY=1`; anything
 * missing refuses, naming the setting, never a value.
 */
export function selectModel(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
): ModelChoice {
  const flag = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (!argv.includes("--real")) {
    if (argv.includes("--model") || argv.includes("--api")) {
      return { refused: "--model and --api need --real", exitCode: 3 };
    }
    return { model: pixelOracleModel(), real: false, secrets: [] };
  }
  const model = flag("--model");
  if (!model || model.startsWith("--"))
    return { refused: "--real needs --model <id>", exitCode: 2 };
  const apiKey = env[API_KEY_ENV];
  if (!apiKey)
    return { refused: `--real needs ${API_KEY_ENV} in the environment`, exitCode: 2 };
  // Without it Node's fetch ignores the proxy, every call fails, and the record scores nothing.
  if ((env.HTTPS_PROXY || env.https_proxy) && env.NODE_USE_ENV_PROXY !== "1")
    return {
      refused:
        "--real behind HTTPS_PROXY needs NODE_USE_ENV_PROXY=1 in the environment",
      exitCode: 2,
    };
  const api = flag("--api") ?? "anthropic";
  const baseUrl = env[BASE_URL_ENV];
  if (api === "openai") {
    if (!baseUrl) return { refused: `--api openai needs ${BASE_URL_ENV}`, exitCode: 2 };
    return {
      model: openAiCompatibleModel({ apiKey, model, baseUrl }),
      real: true,
      secrets: [apiKey],
    };
  }
  if (api !== "anthropic")
    return { refused: "--api must be anthropic or openai", exitCode: 2 };
  return {
    model: anthropicModel({ apiKey, model, ...(baseUrl ? { baseUrl } : {}) }),
    real: true,
    secrets: [apiKey],
  };
}

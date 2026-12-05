// Seam: unit. The visual comparison model test (D-242, D-249, D-524) on fake model adapters only:
// the synthetic set, the scoring with its second try, the refusal to reach a real provider without
// the flag, the key and the proxy setting, and the real adapters' requests against local fakes
// (the image tests' fake Messages API, and a fake fetch). No network and no real key.
import { createHash } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { retrySentence } from "../../src/agent-images/claude-api/loop.ts";
import {
  reply,
  startFakeProxy,
  type FakeProxy,
} from "../../src/agent-images/testing/fake-proxy.ts";
import { compareRasters, crop } from "../../src/core/visual-diff.ts";
import {
  anthropicModel,
  API_KEY_ENV,
  constantModel,
  MAX_OUTPUT_TOKENS,
  ModelCallError,
  openAiCompatibleModel,
  pixelOracleModel,
  requestFor,
  runModelTest,
  scriptedModel,
  selectModel,
} from "./harness.ts";
import { syntheticPairs } from "./pairs.ts";
import { main } from "./run.ts";

/** Shaped like a key so a leak would be found. Not a real key. */
const FAKE_KEY = "sk-not-a-real-key-0123456789abcdef";

describe("the synthetic set", () => {
  it("has 20 pairs, half identical, half with one planted difference of each kind", () => {
    const pairs = syntheticPairs();
    expect(pairs).toHaveLength(20);
    expect(pairs.filter((p) => p.planted === null)).toHaveLength(10);
    expect(new Set(pairs.map((p) => p.planted).filter(Boolean))).toEqual(
      new Set(["colour", "spacing", "copy", "missing_state", "font", "alignment"]),
    );
    // The same bytes every time.
    const digest = (list: typeof pairs) =>
      createHash("sha256")
        .update(list.map((p) => `${p.id}:${p.note}`).join())
        .update(Buffer.concat(list.flatMap((p) => [p.optionPage.data, p.built.data])))
        .digest("hex");
    expect(digest(syntheticPairs())).toBe(digest(pairs));
  });

  it("locates the planted difference and finds none in an identical pair", () => {
    for (const pair of syntheticPairs()) {
      const { summary } = compareRasters(
        crop(pair.optionPage, pair.region),
        pair.built,
      );
      if (pair.planted === null) expect(summary.changedPixels, pair.id).toBe(0);
      else expect(summary.changedPixels, pair.id).toBeGreaterThan(0);
    }
  });

  it("builds each request as the runner builds a run's task: two labelled images and the schema", () => {
    const request = requestFor(
      syntheticPairs()[1] as ReturnType<typeof syntheticPairs>[number],
    );
    expect(request.images.map((i) => i.label)).toEqual([
      "Image 1: the approved option, component status-button, variant Default",
      "Image 2: the built component at the head commit, component status-button, variant Default",
    ]);
    expect(request.input.startsWith("<run_input>")).toBe(true);
    expect(request.system).toContain("cannot_tell");
    expect(request.schema).toHaveProperty("properties.components");
  });
});

describe("the scoring", () => {
  it("scores a model that judges from the located difference as perfect", async () => {
    const record = await runModelTest(pixelOracleModel());
    expect(record).toMatchObject({
      pairs: 20,
      runsPerPair: 3,
      falsePassRate: 0,
      falseFailRate: 0,
      consistency: 1,
      cannotTellRate: 0,
      unusableRate: 0,
      callFailedRate: 0,
      secondTryRate: 0,
      usage: { calls: 60 },
    });
  });

  it("gives a model that always says match a false-pass rate of 1", async () => {
    const record = await runModelTest(constantModel("match"));
    expect(record.falsePassRate).toBe(1);
    expect(record.falseFailRate).toBe(0);
  });

  const answer = (result: string) => ({
    components: [
      {
        component: "status-button",
        variant: "Default",
        result,
        findings: result === "match" ? [] : [{ what: "x", specLine: "" }],
      },
    ],
  });
  const leftOut = "the answer leaves out a compared pair";

  it("gives a refused answer one second try with its rule, and counts every outcome apart", async () => {
    const model = scriptedModel(
      [
        // Pair 1: a match, a cannot_tell, and a broken answer that is broken again.
        answer("match"),
        answer("cannot_tell"),
        { components: [] },
        { components: [] },
        // Pair 2: a differs, a failed call, and text that is not JSON, then a differs.
        answer("differs"),
        new ModelCallError("the model call failed with status 500"),
        "  \n  ",
        answer("differs"),
      ],
      { inputTokens: 1000, outputTokens: 100, reasoningTokens: 40 },
    );
    const record = await runModelTest(model, { pairs: syntheticPairs().slice(0, 2) });
    expect(record.results.map((r) => [r.answers, r.secondTries])).toEqual([
      [["match", "cannot_tell", "unusable"], 1],
      [["differs", "call_failed", "differs"], 1],
    ]);
    expect(record).toMatchObject({
      consistency: 0,
      cannotTellRate: 0.167,
      unusableRate: 0.167,
      callFailedRate: 0.167,
      secondTryRate: 0.333,
      problems: {
        firstAnswers: { [leftOut]: 1, "the answer is not JSON": 1 },
        secondAnswers: { [leftOut]: 1 },
      },
      callFailures: { "the model call failed with status 500": 1 },
      // Eight calls, the failed one reporting no tokens.
      usage: { calls: 8, inputTokens: 7000, outputTokens: 700, reasoningTokens: 280 },
    });
    // The second try carries the first answer's text as written, and the rule it broke.
    expect(model.retries[3]).toEqual({
      previous: '{"components":[]}',
      problem: leftOut,
    });
    expect(model.retries[7]).toEqual({
      previous: "  \n  ",
      problem: "the answer is not JSON",
    });
    expect(model.retries.filter(Boolean)).toHaveLength(2);
  });

  it("scores a usable second answer as the run's answer", async () => {
    const noFindings = {
      components: [{ ...answer("differs").components[0], findings: [] }],
    };
    const record = await runModelTest(scriptedModel([noFindings, answer("differs")]), {
      pairs: syntheticPairs().slice(1, 2),
      runs: 1,
    });
    expect(record.results[0]?.answers).toEqual(["differs"]);
    expect(record.problems.firstAnswers).toEqual({
      "components[0]: differs needs 1 to 10 findings": 1,
    });
  });

  it("never counts a pair whose calls all failed as consistent", async () => {
    const record = await runModelTest(
      scriptedModel([new Error("connect ECONNREFUSED 10.0.0.1:443")]),
      { pairs: syntheticPairs().slice(0, 2) },
    );
    expect(record).toMatchObject({
      consistency: 0,
      callFailedRate: 1,
      unusableRate: 0,
      falsePassRate: 0,
      falseFailRate: 0,
      // A failure that is not the adapter's own names nothing from the error.
      callFailures: { "the model call failed": 6 },
    });
  });
});

describe("the real provider guard", () => {
  it("uses the fake unless --real is given, and refuses --model without --real", () => {
    expect(selectModel([], { [API_KEY_ENV]: FAKE_KEY })).toMatchObject({ real: false });
    expect(selectModel(["--model", "m"], { [API_KEY_ENV]: FAKE_KEY })).toMatchObject({
      exitCode: 3,
    });
  });

  it("refuses --real without the key or a model, naming the setting and never a value", () => {
    expect(selectModel(["--real", "--model", "m"], {})).toEqual({
      refused: `--real needs ${API_KEY_ENV} in the environment`,
      exitCode: 2,
    });
    expect(selectModel(["--real"], { [API_KEY_ENV]: FAKE_KEY })).toEqual({
      refused: "--real needs --model <id>",
      exitCode: 2,
    });
    expect(
      selectModel(["--real", "--api", "openai", "--model", "m"], {
        [API_KEY_ENV]: FAKE_KEY,
      }),
    ).toMatchObject({ exitCode: 2 });
  });

  it("refuses a real run behind an HTTPS proxy unless Node's fetch is told to use it", () => {
    const argv = ["--real", "--model", "m"];
    for (const proxy of [
      { HTTPS_PROXY: "http://proxy:3128" },
      { https_proxy: "http://proxy:3128" },
    ]) {
      expect(selectModel(argv, { [API_KEY_ENV]: FAKE_KEY, ...proxy })).toEqual({
        refused:
          "--real behind HTTPS_PROXY needs NODE_USE_ENV_PROXY=1 in the environment",
        exitCode: 2,
      });
      expect(
        selectModel(argv, {
          [API_KEY_ENV]: FAKE_KEY,
          ...proxy,
          NODE_USE_ENV_PROXY: "1",
        }),
      ).toMatchObject({ real: true });
    }
  });

  it("builds a real adapter only with both, and never prints the key", async () => {
    const choice = selectModel(["--real", "--model", "claude-test-model"], {
      [API_KEY_ENV]: FAKE_KEY,
    });
    expect(choice).toMatchObject({ real: true });
    if (!("model" in choice)) throw new Error("refused");
    expect(choice.model.name).toBe("anthropic:claude-test-model");
    expect(JSON.stringify(choice.model)).not.toContain(FAKE_KEY);
    const lines: string[] = [];
    expect(
      await main(["--real"], { [API_KEY_ENV]: FAKE_KEY }, (l) => lines.push(l)),
    ).toBe(2);
    expect(lines.join("\n")).not.toContain(FAKE_KEY);
  });

  it("names only the status when an OpenAI-compatible call fails, never the key", async () => {
    const model = openAiCompatibleModel({
      apiKey: FAKE_KEY,
      model: "m",
      baseUrl: "http://127.0.0.1:9",
      fetchImpl: async () => new Response(`bad key ${FAKE_KEY}`, { status: 401 }),
    });
    const request = requestFor(
      syntheticPairs()[0] as ReturnType<typeof syntheticPairs>[number],
    );
    await expect(model.answer(request)).rejects.toThrow(
      "the model call failed with status 401",
    );
    await model.answer(request).catch((error: Error) => {
      expect(error.message).not.toContain(FAKE_KEY);
    });
  });

  it("names a timed-out OpenAI-compatible call as such", async () => {
    const model = openAiCompatibleModel({
      apiKey: FAKE_KEY,
      model: "m",
      baseUrl: "http://127.0.0.1:9",
      fetchImpl: async () => {
        throw new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        );
      },
    });
    await expect(model.answer(request0())).rejects.toThrow("the model call timed out");
  });
});

const request0 = () =>
  requestFor(syntheticPairs()[0] as ReturnType<typeof syntheticPairs>[number]);

describe("the real adapters' requests (against local fakes)", () => {
  it("sends the OpenAI-compatible second try as the same conversation, with the output cap", async () => {
    const bodies: { messages: unknown[]; max_tokens: number }[] = [];
    const model = openAiCompatibleModel({
      apiKey: FAKE_KEY,
      model: "m",
      baseUrl: "http://127.0.0.1:9/",
      fetchImpl: async (_url, init) => {
        bodies.push(JSON.parse(init?.body as string));
        return Response.json({
          choices: [{ message: { content: "{}" }, finish_reason: "length" }],
          usage: {
            prompt_tokens: 900,
            completion_tokens: 16000,
            completion_tokens_details: { reasoning_tokens: 15000 },
          },
        });
      },
    });
    expect(await model.answer(request0())).toEqual({
      text: "{}",
      usage: { inputTokens: 900, outputTokens: 16000, reasoningTokens: 15000 },
      atOutputCap: true,
    });
    await model.answer(request0(), { previous: "{}", problem: "the rule" });
    const [first, second] = bodies;
    expect(first?.max_tokens).toBe(MAX_OUTPUT_TOKENS);
    expect(second?.messages.slice(0, first?.messages.length)).toEqual(first?.messages);
    expect(second?.messages.slice(-2)).toEqual([
      { role: "assistant", content: "{}" },
      { role: "user", content: retrySentence("the rule") },
    ]);
  });

  describe("Anthropic's Messages API", () => {
    let proxy: FakeProxy;
    beforeEach(async () => {
      proxy = await startFakeProxy();
    });
    afterEach(async () => {
      await proxy.close();
    });

    it("sends the second try as the image does with structured outputs, and reports the tokens", async () => {
      proxy.replies.push(
        reply.text("first", { input_tokens: 800, output_tokens: 30 }),
        reply.text("second"),
      );
      const model = anthropicModel({
        apiKey: FAKE_KEY,
        model: "claude-test-model",
        baseUrl: proxy.modelBaseUrl,
      });
      expect(await model.answer(request0())).toEqual({
        text: "first",
        usage: { inputTokens: 800, outputTokens: 30 },
        atOutputCap: false,
      });
      expect(
        (await model.answer(request0(), { previous: "first", problem: "the rule" }))
          .text,
      ).toBe("second");
      const [first, second] = proxy.modelRequests.map((r) => r.body);
      expect(first?.max_tokens).toBe(MAX_OUTPUT_TOKENS);
      const messages = (body: typeof first) => body?.messages as unknown[];
      expect(messages(second).slice(0, 1)).toEqual(messages(first));
      expect(messages(second).slice(1)).toEqual([
        { role: "assistant", content: "first" },
        { role: "user", content: retrySentence("the rule") },
      ]);
    });
  });

  it("prints one redacted record for the fake run", async () => {
    const lines: string[] = [];
    expect(await main([], {}, (l) => lines.push(l))).toBe(0);
    expect(JSON.parse(lines.join("\n"))).toMatchObject({
      real: false,
      falsePassRate: 0,
    });
  });
});

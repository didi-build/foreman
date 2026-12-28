import { describe, expect, it } from "vitest";

import { createDeepInfraBill } from "./deepinfra.ts";

// Adapter contract: DeepInfra's answers as they came on 2026-12-28, cut down. No network.

const FROM = new Date("2026-12-06T05:00:00Z");
const TO = new Date("2026-12-07T05:00:00Z");
const KEY = "made-up-key";
const line = (model: string, kind: string, units: number, rate: number) => ({
  model: { provider: "di", model_name: model, task: "text-generation", plan_id: "f" },
  units,
  rate,
  cost: Math.round(units * rate),
  pricing_type: kind,
});
const BILL = {
  initial_month: "2026.11",
  months: [
    {
      period: "2026.12",
      items: [
        line("maker/one", "input_tokens", 50_000, 0.00002),
        line("maker/one", "cached_tokens", 1_000_000, 0.000005),
        line("maker/one", "output_tokens", 30_000, 0.0001),
        // The same kind twice: once at Flex and once at Standard.
        line("maker/one", "output_tokens", 10_000, 0.00012),
        line("maker/two", "output_tokens", 100, 0.0001),
      ],
    },
  ],
};
const STATS = [
  { model_name: "maker/one", requests: 81 },
  { model_name: "maker/two", requests: 2 },
  { model_name: "maker/idle", requests: 0 },
];

function bill(answers: Record<string, unknown>, status = 200) {
  const asked: { url: string; headers: unknown }[] = [];
  const reader = createDeepInfraBill({
    key: async () => KEY,
    fetch: async (input, init) => {
      const url = String(input);
      asked.push({ url, headers: init?.headers });
      return Response.json(answers[new URL(url).pathname], { status });
    },
  });
  return { asked, read: () => reader.read(FROM, TO) };
}
const both = { "/payment/usage": BILL, "/deploy/stats": STATS };

describe("DeepInfra's bill (adapter contract: ADR 0132, D-623)", () => {
  it("adds up each model's dollars, tokens and requests", async () => {
    const [one, two, ...rest] = await bill(both).read();
    expect(rest).toEqual([]);
    expect(one).toMatchObject({
      model: "maker/one",
      requests: 81,
      inputTokens: 1_050_000,
      cachedTokens: 1_000_000,
      outputTokens: 40_000,
    });
    expect(one?.usd).toBeCloseTo(0.102, 9);
    // Below a cent, where the line's own cost would be zero.
    expect(two?.usd).toBeCloseTo(0.0001, 9);
  });

  it("asks for the window up to its last second, with the key in the header only", async () => {
    const { asked, read } = bill(both);
    await read();
    expect(asked.map(({ url }) => url)).toEqual([
      "https://api.deepinfra.com/payment/usage?from=1796533200&to=1796619599",
      "https://api.deepinfra.com/deploy/stats?from=1796533200&to=1796619599",
    ]);
    expect(asked[0]?.headers).toEqual({ authorization: `Bearer ${KEY}` });
  });

  it.each([
    ["a refusal", bill(both, 403), "DeepInfra answered 403 for /payment/usage"],
    [
      "a bill of another shape",
      bill({ ...both, "/payment/usage": { months: [{ items: [{ units: "3" }] }] } }),
      "DeepInfra's bill is not in the shape it describes",
    ],
    [
      "counts of another shape",
      bill({ ...both, "/deploy/stats": { detail: "no" } }),
      "DeepInfra's request counts are not in the shape it describes",
    ],
  ])(
    "throws on %s, naming the step and never the key",
    async (_label, it_, message) => {
      await expect(it_.read()).rejects.toThrow(message);
      expect(message).not.toContain(KEY);
    },
  );
});

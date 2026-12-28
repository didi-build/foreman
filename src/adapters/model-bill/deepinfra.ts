// DeepInfra's bill and request counts (ADR 0132, D-623), over its public API: `GET /payment/usage`
// gives units and price per model and kind of token, `GET /deploy/stats` the requests per model
// (https://api.deepinfra.com/openapi.json, read 2026-12-28). Both take a window in Unix seconds and
// count its last second in; the bill refuses one that ends in the future or starts more than about
// a month ago.
//
// The key needs the scopes `billing:read` and `models:read`. It is read by path on each use and
// never logged, returned or put in an error. An answer that is not as described throws, naming the
// step only, so a change at DeepInfra never stores a wrong number.
import type { ModelBill } from "../../core/model-bills.ts";
import type { BilledModel } from "../../core/store.ts";

const SERVER = "https://api.deepinfra.com";
const TIMEOUT_MS = 20_000;

export class ModelBillError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelBillError";
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isAmount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export function createDeepInfraBill(options: {
  key: () => Promise<string>;
  fetch?: typeof fetch;
}): ModelBill {
  const send = options.fetch ?? fetch;

  async function get(path: string, from: Date, to: Date): Promise<unknown> {
    let key: string;
    try {
      key = await options.key();
    } catch {
      throw new ModelBillError("DeepInfra's key could not be read");
    }
    const seconds = (at: Date) => Math.floor(at.getTime() / 1000);
    let response: Response;
    try {
      response = await send(
        `${SERVER}${path}?from=${seconds(from)}&to=${seconds(to) - 1}`,
        {
          headers: { authorization: `Bearer ${key}` },
          redirect: "error",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
      );
    } catch {
      throw new ModelBillError("DeepInfra could not be reached");
    }
    if (!response.ok) {
      throw new ModelBillError(`DeepInfra answered ${response.status} for ${path}`);
    }
    try {
      return await response.json();
    } catch {
      throw new ModelBillError(`DeepInfra's answer for ${path} is not JSON`);
    }
  }

  return {
    async read(from, to) {
      const bill = await get("/payment/usage", from, to);
      const stats = await get("/deploy/stats", from, to);
      const models = new Map<string, BilledModel>();
      const of = (model: string): BilledModel => {
        const known = models.get(model) ?? {
          model,
          usd: 0,
          requests: 0,
          inputTokens: 0,
          cachedTokens: 0,
          outputTokens: 0,
        };
        models.set(model, known);
        return known;
      };
      for (const { model, units, rate, kind } of billLines(bill)) {
        const used = of(model);
        // The rate is in cents for each unit. The line's own cost is rounded to whole cents.
        used.usd += (units * rate) / 100;
        if (kind === "input_tokens") used.inputTokens += units;
        if (kind === "output_tokens") used.outputTokens += units;
        if (kind === "cached_tokens") {
          used.inputTokens += units;
          used.cachedTokens += units;
        }
      }
      for (const { model, requests } of statLines(stats))
        of(model).requests += requests;
      return [...models.values()]
        .filter(({ usd, requests }) => usd > 0 || requests > 0)
        .sort((a, b) => a.model.localeCompare(b.model));
    },
  };
}

function billLines(
  answer: unknown,
): { model: string; units: number; rate: number; kind: unknown }[] {
  const wrong = new ModelBillError("DeepInfra's bill is not in the shape it describes");
  if (!isObject(answer) || !Array.isArray(answer.months)) throw wrong;
  return answer.months.flatMap((month: unknown) => {
    if (!isObject(month) || !Array.isArray(month.items)) throw wrong;
    return month.items.map((item: unknown) => {
      if (!isObject(item) || !isObject(item.model)) throw wrong;
      const { units, rate, pricing_type: kind } = item;
      const model = item.model.model_name;
      if (typeof model !== "string" || !isAmount(units) || !isAmount(rate)) throw wrong;
      return { model, units, rate, kind };
    });
  });
}

function statLines(answer: unknown): { model: string; requests: number }[] {
  const wrong = new ModelBillError(
    "DeepInfra's request counts are not in the shape it describes",
  );
  if (!Array.isArray(answer)) throw wrong;
  return answer.map((line: unknown) => {
    if (!isObject(line)) throw wrong;
    const { model_name: model, requests } = line;
    if (typeof model !== "string" || !isAmount(requests)) throw wrong;
    return { model, requests };
  });
}

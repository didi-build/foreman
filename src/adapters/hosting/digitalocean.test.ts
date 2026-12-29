import { describe, expect, it } from "vitest";

import { createDigitalOceanHosting } from "./digitalocean.ts";

// Adapter contract: DigitalOcean's answers as they came on 2026-12-28, cut down. No network.

const TOKEN = "made-up-token";
const PREVIEW = "11111111-1111-4111-8111-111111111111";
const LAST = "22222222-2222-4222-8222-222222222222";
const FROM = new Date("2026-12-28T05:00:00Z");
const TO = new Date("2026-12-28T06:00:00Z");
const GB = 2 ** 30;

const metrics = (...result: unknown[]) => ({
  status: "success",
  data: { resultType: "matrix", result },
});
const series = (values: [number, string][], mode?: string) => ({
  metric: { host_id: "7", ...(mode === undefined ? {} : { mode }) },
  values,
});
const ANSWERS: Record<string, unknown> = {
  "/v2/customers/my/invoices": {
    invoices: [{ invoice_uuid: LAST, amount: "38.93", invoice_period: "2026-11" }],
    invoice_preview: {
      invoice_uuid: PREVIEW,
      amount: "52.81",
      invoice_period: "2026-12",
      updated_at: "2026-12-28T06:42:11Z",
    },
  },
  [`/v2/customers/my/invoices/${PREVIEW}/summary`]: {
    amount: "52.81",
    taxes: { name: "Taxes", amount: "6.08" },
  },
  [`/v2/customers/my/invoices/${LAST}/summary`]: {
    amount: "38.93",
    taxes: { name: "Taxes", amount: "4.48" },
  },
  "/v2/droplets": {
    droplets: [{ id: 7, name: "platform-3l1mjr", created_at: "2026-12-27T04:04:09Z" }],
  },
  "/v2/monitoring/metrics/droplet/cpu": metrics(
    series(
      [
        [1798434000, "90"],
        [1798434600, "1000.5"],
      ],
      "idle",
    ),
    series(
      [
        [1798434000, "10"],
        [1798434600, "99.5"],
      ],
      "user",
    ),
  ),
  "/v2/monitoring/metrics/droplet/memory_total": metrics(
    series([
      [1798434000, String(4 * GB)],
      [1798434600, String(4 * GB)],
    ]),
  ),
  "/v2/monitoring/metrics/droplet/memory_available": metrics(
    series([
      [1798434000, String(2.5 * GB)],
      [1798434600, String(2 * GB)],
    ]),
  ),
};

function digitalOcean(over: Record<string, unknown> = {}, status = 200) {
  const asked: { url: string; headers: unknown }[] = [];
  const hosting = createDigitalOceanHosting({
    token: async () => `${TOKEN}\n`,
    fetch: async (input, init) => {
      const url = String(input);
      asked.push({ url, headers: init?.headers });
      return Response.json({ ...ANSWERS, ...over }[new URL(url).pathname], { status });
    },
  });
  return { asked, hosting };
}

describe("DigitalOcean's bill and servers (adapter contract: ADR 0132, D-649)", () => {
  it("reads this month's bill so far and last month's, tax included", async () => {
    expect(await digitalOcean().hosting.bills()).toEqual([
      {
        month: "2026-12",
        usd: 52.81,
        taxUsd: 6.08,
        billedThrough: new Date("2026-12-28T06:42:11Z"),
      },
      {
        month: "2026-11",
        usd: 38.93,
        taxUsd: 4.48,
        billedThrough: new Date("2026-12-01T00:00:00Z"),
      },
    ]);
  });

  it("lists the servers there are now", async () => {
    expect(await digitalOcean().hosting.servers()).toEqual([
      { id: "7", name: "platform-3l1mjr", since: new Date("2026-12-27T04:04:09Z") },
    ]);
  });

  it("reads a server's memory and processor time, with the token in the header only", async () => {
    const { asked, hosting } = digitalOcean();
    expect(await hosting.samples("7", FROM, TO)).toEqual([
      { at: FROM, memoryUsedGb: 1.5, cpuSeconds: 100, idleSeconds: 90 },
      {
        at: new Date("2026-12-28T05:10:00Z"),
        memoryUsedGb: 2,
        cpuSeconds: 1100,
        idleSeconds: 1000.5,
      },
    ]);
    expect(asked[0]).toEqual({
      url: "https://api.digitalocean.com/v2/monitoring/metrics/droplet/cpu?host_id=7&start=1798434000&end=1798437600",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
  });

  it("has no samples for a server that is too new to have numbers", async () => {
    const { hosting } = digitalOcean({
      "/v2/monitoring/metrics/droplet/memory_total": metrics(),
    });
    expect(await hosting.samples("7", FROM, TO)).toEqual([]);
  });

  it("says what went wrong, without the token", async () => {
    await expect(digitalOcean({}, 401).hosting.bills()).rejects.toThrow(
      /^DigitalOcean answered 401 for \/v2\/customers\/my\/invoices$/,
    );
    const changed = {
      [`/v2/customers/my/invoices/${LAST}/summary`]: { amount: 38.93 },
    };
    await expect(digitalOcean(changed).hosting.bills()).rejects.toThrow(
      "DigitalOcean's invoice is not in the shape it describes",
    );
    const noServers = { "/v2/droplets": { message: "moved" } };
    await expect(digitalOcean(noServers).hosting.servers()).rejects.toThrow(
      "DigitalOcean's list of servers is not in the shape it describes",
    );
  });
});

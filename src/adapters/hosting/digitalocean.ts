// DigitalOcean's bill and its servers' use (ADR 0132, D-649), over its public API v2
// (https://docs.digitalocean.com/reference/api/, read 2026-12-28): the invoices with the running
// month's preview, the Droplets (a cluster's nodes are Droplets), and the monitoring metrics.
//
// The token has the scopes `billing:read`, `monitoring:read` and `droplet:read` only. It is read by
// path on each use and never logged, returned or put in an error. An answer that is not as
// described throws, naming the step only, so a change at DigitalOcean never stores a wrong number.
import type { Hosting, HostedServer, ServerSample } from "../../core/hosting.ts";

const SERVER = "https://api.digitalocean.com";
const TIMEOUT_MS = 20_000;
const GB = 2 ** 30;

export class HostingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostingError";
  }
}

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A number that DigitalOcean writes as text, such as an amount in dollars. */
function amountOf(value: unknown, of: string): number {
  const amount = typeof value === "string" && value !== "" ? Number(value) : NaN;
  if (!Number.isFinite(amount) || amount < 0) throw notAsDescribed(of);
  return amount;
}

const notAsDescribed = (of: string): HostingError =>
  new HostingError(`DigitalOcean's ${of} is not in the shape it describes`);

export function createDigitalOceanHosting(options: {
  token: () => Promise<string>;
  fetch?: typeof fetch;
}): Hosting {
  const send = options.fetch ?? fetch;

  async function get(
    path: string,
    query: Record<string, string> = {},
  ): Promise<Fields> {
    let token: string;
    try {
      token = (await options.token()).trim();
    } catch {
      throw new HostingError("DigitalOcean's token could not be read");
    }
    const search = new URLSearchParams(query).toString();
    let response: Response;
    try {
      response = await send(`${SERVER}${path}${search === "" ? "" : `?${search}`}`, {
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new HostingError("DigitalOcean could not be reached");
    }
    const of = path.replace(/[0-9a-f-]{36}/, "<id>");
    if (!response.ok) {
      throw new HostingError(`DigitalOcean answered ${response.status} for ${of}`);
    }
    const answer: unknown = await response.json().catch(() => null);
    if (!isObject(answer)) throw notAsDescribed(`answer for ${of}`);
    return answer;
  }

  /** One metric of a server: per series, its labels and its value at each time in seconds. */
  async function metric(
    name: string,
    host: string,
    from: Date,
    to: Date,
  ): Promise<{ labels: Fields; values: Map<number, number> }[]> {
    const seconds = (at: Date) => String(Math.floor(at.getTime() / 1000));
    const { data } = await get(`/v2/monitoring/metrics/droplet/${name}`, {
      host_id: host,
      start: seconds(from),
      end: seconds(to),
    });
    if (!isObject(data) || !Array.isArray(data.result)) throw notAsDescribed(name);
    return data.result.map((series: unknown) => {
      if (
        !isObject(series) ||
        !isObject(series.metric) ||
        !Array.isArray(series.values)
      ) {
        throw notAsDescribed(name);
      }
      const values = series.values.map((point: unknown): [number, number] => {
        if (!Array.isArray(point) || typeof point[0] !== "number") {
          throw notAsDescribed(name);
        }
        return [point[0], amountOf(point[1], name)];
      });
      return { labels: series.metric, values: new Map(values) };
    });
  }

  async function samples(host: string, from: Date, to: Date): Promise<ServerSample[]> {
    const [cpu, [total], [available]] = await Promise.all([
      metric("cpu", host, from, to),
      metric("memory_total", host, from, to),
      metric("memory_available", host, from, to),
    ]);
    const idle = cpu.find(({ labels }) => labels.mode === "idle");
    // A new server has no numbers yet, and one removed over two weeks ago none any more.
    if (idle === undefined || total === undefined || available === undefined) return [];
    const read: ServerSample[] = [];
    for (const [at, idleSeconds] of idle.values) {
      const has = total.values.get(at);
      const free = available.values.get(at);
      if (has === undefined || free === undefined) continue;
      read.push({
        at: new Date(at * 1000),
        memoryUsedGb: Math.max(0, has - free) / GB,
        cpuSeconds: cpu.reduce((sum, { values }) => sum + (values.get(at) ?? 0), 0),
        idleSeconds,
      });
    }
    return read;
  }

  return {
    async bills() {
      const { invoices, invoice_preview: preview } = await get(
        "/v2/customers/my/invoices",
        { per_page: "1" },
      );
      if (!Array.isArray(invoices)) throw notAsDescribed("list of invoices");
      const latest = [preview, invoices[0]].filter((invoice) => invoice !== undefined);
      return Promise.all(
        latest.map(async (invoice: unknown) => {
          if (!isObject(invoice)) throw notAsDescribed("invoice");
          const {
            invoice_uuid: id,
            invoice_period: month,
            updated_at: updated,
          } = invoice;
          if (typeof id !== "string" || typeof month !== "string") {
            throw notAsDescribed("invoice");
          }
          const { amount, taxes } = await get(
            `/v2/customers/my/invoices/${id}/summary`,
          );
          if (!isObject(taxes)) throw notAsDescribed("invoice");
          const billedThrough =
            typeof updated === "string" ? new Date(updated) : endOfMonth(month);
          if (Number.isNaN(billedThrough.getTime())) throw notAsDescribed("invoice");
          return {
            month,
            usd: amountOf(amount, "invoice"),
            taxUsd: amountOf(taxes.amount, "invoice"),
            billedThrough,
          };
        }),
      );
    },

    async servers() {
      const { droplets } = await get("/v2/droplets", { per_page: "200" });
      if (!Array.isArray(droplets)) throw notAsDescribed("list of servers");
      return droplets.map((droplet: unknown): HostedServer => {
        if (!isObject(droplet)) throw notAsDescribed("list of servers");
        const { id, name, created_at: created } = droplet;
        const since = new Date(typeof created === "string" ? created : NaN);
        if (
          typeof id !== "number" ||
          typeof name !== "string" ||
          Number.isNaN(since.getTime())
        ) {
          throw notAsDescribed("list of servers");
        }
        return { id: String(id), name, since };
      });
    },

    samples,
  };
}

/** The end of a month given as YYYY-MM. DigitalOcean counts in UTC. */
function endOfMonth(month: string): Date {
  const [year = NaN, number = NaN] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number, 1));
}

// What hosting really costs and how busy the servers are (ADR 0132, D-649, D-650). The daily check calls
// `saveHosting`, which stores the provider's bill for this month and the last, and how much memory
// and processor time each server used. The provider is behind a port
// (src/adapters/hosting/digitalocean.ts).
import { APP_SERVERS } from "./app-servers.ts";
import type { Clock } from "./library.ts";
import type { HostingBill, ServerUseDay, ServerUseStep, StoreOps } from "./store.ts";
import { addDays, nextDay, startOfTorontoDay, torontoDay } from "./toronto-day.ts";

export const HOSTING_PROVIDER = "digitalocean";

/** The days of server use the app shows, today included. */
export const SERVER_USE_DAYS = 7;

/** The days the provider keeps a server's numbers, today included. It keeps them that long after the
 * server is gone. */
const KEPT_DAYS = 15;

/**
 * The servers that DigitalOcean replaced on 2026-12-27, before Foreman stored any id (D-650). Only
 * the first reading uses them. Remove them once it has been made.
 */
const REMOVED_BEFORE_FIRST_READING: Record<string, string[]> = {
  platform: ["629935030"],
  agents: ["629936283"],
};

/** How long one step of a server's day is. */
export const STEP_MS = 3 * 60 * 60_000;

/** The first of the days of server use that end on `today`. */
export const firstServerDay = (today: string): string =>
  addDays(today, 1 - SERVER_USE_DAYS);

/** One measurement of a server. The times only ever grow, until the server starts again. */
export interface ServerSample {
  at: Date;
  memoryUsedGb: number;
  /** Seconds of processor time so far, of all cores, and how many of them were idle. */
  cpuSeconds: number;
  idleSeconds: number;
}

/** The servers there are now: a node's name starts with its pool's, such as `platform-3l1mjr`. */
export interface HostedServer {
  /** The provider's id. A server that replaces another has a new one. */
  id: string;
  name: string;
  since: Date;
}

export interface Hosting {
  /** The running month's bill so far, and the last month's. */
  bills(): Promise<Omit<HostingBill, "provider" | "readAt">[]>;
  servers(): Promise<HostedServer[]>;
  /** A server's measurements. The provider still has those of a server removed lately. */
  samples(id: string, from: Date, to: Date): Promise<ServerSample[]>;
}

export interface HostingDeps {
  store: Pick<StoreOps, "saveHostingBill" | "saveServerUseDay" | "listServerUseDays">;
  clock: Clock;
  hosting: Hosting;
}

/**
 * The most memory in use and the idle share in each step of the day that starts at `start`. While a
 * server is replaced there are two of it: the busier one counts.
 */
export function stepsOf(servers: ServerSample[][], start: Date): ServerUseStep[] {
  const steps = new Map<number, ServerUseStep>();
  for (const samples of servers) {
    const times = new Map<number, { cpu: number; idle: number; memoryGb: number }>();
    for (const [index, sample] of samples.entries()) {
      const step = Math.floor((sample.at.getTime() - start.getTime()) / STEP_MS);
      const sum = times.get(step) ?? { cpu: 0, idle: 0, memoryGb: 0 };
      const before = samples[index - 1];
      const cpu = before === undefined ? 0 : sample.cpuSeconds - before.cpuSeconds;
      const idle = before === undefined ? 0 : sample.idleSeconds - before.idleSeconds;
      // The times start from zero again when the server does.
      if (cpu > 0 && idle >= 0) {
        sum.cpu += cpu;
        sum.idle += idle;
      }
      sum.memoryGb = Math.max(sum.memoryGb, sample.memoryUsedGb);
      times.set(step, sum);
    }
    for (const [step, { cpu, idle, memoryGb }] of times) {
      if (cpu === 0) continue;
      const known = steps.get(step);
      steps.set(step, {
        at: new Date(start.getTime() + step * STEP_MS).toISOString(),
        memoryGb: round(Math.max(memoryGb, known?.memoryGb ?? 0)),
        idle: round(Math.min(idle / cpu, known?.idle ?? 1)),
      });
    }
  }
  return [...steps].sort(([a], [b]) => a - b).map(([, step]) => step);
}

const round = (value: number): number => Math.round(value * 100) / 100;

/**
 * Stores the bills and the days of use that are due: those not stored yet, the last one stored,
 * since it was read before it ended, and today. Returns why it stopped, or null: the daily check is
 * Didi's page first, so numbers that cannot be read must not cost Didi the page.
 */
export async function saveHosting({
  store,
  clock,
  hosting,
}: HostingDeps): Promise<string | null> {
  try {
    const now = clock.now();
    for (const bill of await hosting.bills()) {
      await store.saveHostingBill({ ...bill, provider: HOSTING_PROVIDER, readAt: now });
    }
    const today = torontoDay(now);
    const oldest = addDays(today, 1 - KEPT_DAYS);
    const stored = await store.listServerUseDays(oldest);
    const servers = await hosting.servers();
    for (let day = stored.at(-1)?.day ?? oldest; day <= today; day = nextDay(day)) {
      const start = startOfTorontoDay(day);
      const dayEnd = startOfTorontoDay(nextDay(day));
      const end = dayEnd < now ? dayEnd : now;
      for (const { id: server } of APP_SERVERS) {
        const read = await Promise.all(
          [...hostsOf(server, servers, stored, end)].map(async (host) => ({
            host,
            // A measurement at the very end is the next day's.
            samples: (await hosting.samples(host, start, end)).filter(
              ({ at }) => at < end,
            ),
          })),
        );
        const measured = read.filter(({ samples }) => samples.length > 0);
        const steps = stepsOf(
          measured.map(({ samples }) => samples),
          start,
        );
        if (steps.length > 0) {
          const hosts = measured.map(({ host }) => host);
          await store.saveServerUseDay({ server, day, steps, hosts, readAt: now });
        }
      }
    }
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * The ids to read one of Foreman's servers from: the ones it has now that were there before `end`,
 * and the ones of its last stored day, which may have been replaced since.
 */
function hostsOf(
  server: string,
  servers: HostedServer[],
  stored: ServerUseDay[],
  end: Date,
): Set<string> {
  const before =
    stored.length === 0
      ? REMOVED_BEFORE_FIRST_READING[server]
      : stored.filter((day) => day.server === server).at(-1)?.hosts;
  const now = servers.filter(
    ({ name, since }) => name.startsWith(`${server}-`) && since < end,
  );
  return new Set([...(before ?? []), ...now.map(({ id }) => id)]);
}

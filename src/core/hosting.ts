// What hosting really costs and how busy the servers are (ADR 0132, D-648). The daily check calls
// `saveHosting`, which stores the provider's bill for this month and the last, and how much memory
// and processor time each server used. The provider is behind a port
// (src/adapters/hosting/digitalocean.ts).
import { APP_SERVERS } from "./app-servers.ts";
import type { Clock } from "./library.ts";
import type { HostingBill, ServerUseStep, StoreOps } from "./store.ts";
import { addDays, nextDay, startOfTorontoDay, torontoDay } from "./toronto-day.ts";

export const HOSTING_PROVIDER = "digitalocean";

/** The days of server use the app shows, today included. */
export const SERVER_USE_DAYS = 7;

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
  name: string;
  samples: ServerSample[];
}

export interface Hosting {
  /** The running month's bill so far, and the last month's. */
  bills(): Promise<Omit<HostingBill, "provider" | "readAt">[]>;
  servers(from: Date, to: Date): Promise<HostedServer[]>;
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
export function stepsOf(servers: HostedServer[], start: Date): ServerUseStep[] {
  const steps = new Map<number, ServerUseStep>();
  for (const { samples } of servers) {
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
    const first = firstServerDay(today);
    const lastStored = (await store.listServerUseDays(first)).at(-1)?.day ?? first;
    for (let day = lastStored; day <= today; day = nextDay(day)) {
      const start = startOfTorontoDay(day);
      const end = startOfTorontoDay(nextDay(day));
      const servers = await hosting.servers(start, end < now ? end : now);
      for (const { id } of APP_SERVERS) {
        const steps = stepsOf(
          servers.filter(({ name }) => name.startsWith(`${id}-`)),
          start,
        );
        if (steps.length > 0) {
          await store.saveServerUseDay({ server: id, day, steps, readAt: now });
        }
      }
    }
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

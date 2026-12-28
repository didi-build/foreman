// Seam: which of DigitalOcean's numbers are stored, and how a server's day is summed up (ADR 0132,
// D-649), with the memory store and a fake provider. Made-up data only.
import { describe, expect, it } from "vitest";

import { saveHosting, stepsOf, type Hosting, type ServerSample } from "./hosting.ts";
import { createMemoryStore } from "./memory-store.ts";

const START = new Date("2026-12-28T05:00:00Z");
const at = (minutes: number, over: Partial<ServerSample> = {}): ServerSample => ({
  at: new Date(START.getTime() + minutes * 60_000),
  memoryUsedGb: 1,
  cpuSeconds: minutes * 100,
  idleSeconds: minutes * 80,
  ...over,
});

describe("a server's day (unit)", () => {
  it("has the most memory and the idle share of every three hours", () => {
    const samples = [
      at(0),
      at(60, { memoryUsedGb: 1.5 }),
      at(120),
      at(180),
      at(240, { idleSeconds: 180 * 80 + 60 * 50 }),
    ];
    expect(stepsOf([{ name: "platform-a", samples }], START)).toEqual([
      { at: "2026-12-28T05:00:00.000Z", memoryGb: 1.5, idle: 0.8 },
      { at: "2026-12-28T08:00:00.000Z", memoryGb: 1, idle: 0.65 },
    ]);
  });

  it("goes on when the server starts again and its times count from zero", () => {
    const again = { cpuSeconds: 10, idleSeconds: 1 };
    const later = { cpuSeconds: 110, idleSeconds: 61 };
    expect(
      stepsOf(
        [{ name: "platform-a", samples: [at(60), at(70, again), at(80, later)] }],
        START,
      ),
    ).toEqual([{ at: "2026-12-28T05:00:00.000Z", memoryGb: 1, idle: 0.6 }]);
  });

  it("counts the busier one while a server is replaced", () => {
    const old = { name: "platform-a", samples: [at(0), at(60)] };
    const busy = [at(0), at(60, { idleSeconds: 60 * 20, memoryUsedGb: 3 })];
    expect(stepsOf([old, { name: "platform-b", samples: busy }], START)).toEqual([
      { at: "2026-12-28T05:00:00.000Z", memoryGb: 3, idle: 0.2 },
    ]);
  });
});

function setup(now: string) {
  const store = createMemoryStore();
  const asked: string[] = [];
  let time = new Date(now);
  const hosting: Hosting = {
    bills: () =>
      Promise.resolve([
        { month: "2026-12", usd: 52.81, taxUsd: 6.08, billedThrough: START },
      ]),
    servers(from, to) {
      asked.push(`${from.toISOString()} ${to.toISOString()}`);
      const samples = [0, 60].map((minutes) => ({
        ...at(minutes),
        at: new Date(from.getTime() + minutes * 60_000),
      }));
      // The last is not one of Foreman's.
      return Promise.resolve(
        ["platform-3l1mjr", "agents-3l1ml0", "other"].map((name) => ({
          name,
          samples,
        })),
      );
    },
  };
  return {
    store,
    asked,
    save: () => saveHosting({ store, clock: { now: () => time }, hosting }),
    setNow: (next: string) => (time = new Date(next)),
  };
}

describe("reading DigitalOcean (unit)", () => {
  it("first reads the week the app shows, today up to now", async () => {
    const f = setup("2026-12-28T11:00:00Z");
    expect(await f.save()).toBeNull();
    expect(f.asked).toHaveLength(7);
    expect(f.asked[0]).toBe("2026-12-22T05:00:00.000Z 2026-12-23T05:00:00.000Z");
    expect(f.asked.at(-1)).toBe("2026-12-28T05:00:00.000Z 2026-12-28T11:00:00.000Z");
    const stored = await f.store.listServerUseDays("2026-12-28");
    expect(stored.map(({ server }) => server)).toEqual(["agents", "platform"]);
  });

  it("then reads the day it had only in part, and the new one", async () => {
    const f = setup("2026-12-28T11:00:00Z");
    await f.save();
    f.asked.length = 0;
    f.setNow("2026-12-29T11:00:00Z");
    expect(await f.save()).toBeNull();
    expect(f.asked).toEqual([
      "2026-12-28T05:00:00.000Z 2026-12-29T05:00:00.000Z",
      "2026-12-29T05:00:00.000Z 2026-12-29T11:00:00.000Z",
    ]);
  });
});

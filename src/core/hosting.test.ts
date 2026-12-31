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
    expect(stepsOf([samples], START)).toEqual([
      { at: "2026-12-28T05:00:00.000Z", memoryGb: 1.5, idle: 0.8 },
      { at: "2026-12-28T08:00:00.000Z", memoryGb: 1, idle: 0.65 },
    ]);
  });

  it("goes on when the server starts again and its times count from zero", () => {
    const again = { cpuSeconds: 10, idleSeconds: 1 };
    const later = { cpuSeconds: 110, idleSeconds: 61 };
    expect(stepsOf([[at(60), at(70, again), at(80, later)]], START)).toEqual([
      { at: "2026-12-28T05:00:00.000Z", memoryGb: 1, idle: 0.6 },
    ]);
  });

  it("counts the busier one while a server is replaced", () => {
    const old = [at(0), at(60)];
    const busy = [at(0), at(60, { idleSeconds: 60 * 20, memoryUsedGb: 3 })];
    expect(stepsOf([old, busy], START)).toEqual([
      { at: "2026-12-28T05:00:00.000Z", memoryGb: 3, idle: 0.2 },
    ]);
  });
});

const DAY = 24 * 60 * 60_000;

/** A provider with servers that measure once an hour, from when they start until they are gone. */
function setup(now: string) {
  const store = createMemoryStore();
  let time = new Date(now);
  const all = new Map<string, { name: string; since: Date; until?: Date }>();
  const asked: { id: string; from: string; to: string }[] = [];
  const hosting: Hosting = {
    bills: () =>
      Promise.resolve([
        { month: "2026-12", usd: 52.81, taxUsd: 6.08, billedThrough: START },
      ]),
    servers: () =>
      Promise.resolve(
        [...all].flatMap(([id, { name, since, until }]) =>
          until === undefined ? [{ id, name, since }] : [],
        ),
      ),
    samples(id, from, to) {
      asked.push({ id, from: from.toISOString(), to: to.toISOString() });
      const server = all.get(id);
      const samples: ServerSample[] = [];
      for (let ms = from.getTime(); ms <= to.getTime(); ms += DAY / 24) {
        const moment = new Date(ms);
        if (server === undefined || moment < server.since) continue;
        if (server.until !== undefined && moment >= server.until) continue;
        const minutes = (ms - server.since.getTime()) / 60_000;
        samples.push({ ...at(minutes), at: moment });
      }
      return Promise.resolve(samples);
    },
  };
  return {
    store,
    asked,
    add: (id: string, name: string, since: string) =>
      all.set(id, { name, since: new Date(since) }),
    remove(id: string, until: string) {
      const server = all.get(id);
      if (server !== undefined) server.until = new Date(until);
    },
    save: () => saveHosting({ store, clock: { now: () => time }, hosting }),
    setNow: (next: string) => (time = new Date(next)),
  };
}

describe("reading DigitalOcean (unit)", () => {
  it("first reads all the days that are kept, today up to now", async () => {
    const f = setup("2026-12-28T11:00:00Z");
    f.add("1", "platform-a", "2026-12-01T00:00:00Z");
    f.add("2", "agents-a", "2026-12-28T05:00:00Z");
    f.add("3", "other", "2026-12-01T00:00:00Z");
    expect(await f.save()).toBeNull();
    const platform = f.asked.filter(({ id }) => id === "1");
    expect(platform).toHaveLength(15);
    expect(platform[0]).toMatchObject({
      from: "2026-12-14T05:00:00.000Z",
      to: "2026-12-15T05:00:00.000Z",
    });
    expect(platform.at(-1)).toMatchObject({
      from: "2026-12-28T05:00:00.000Z",
      to: "2026-12-28T11:00:00.000Z",
    });
    // Not before it was there, and never a server that is not Foreman's.
    expect(f.asked.filter(({ id }) => id === "2")).toHaveLength(1);
    expect(f.asked.filter(({ id }) => id === "3")).toHaveLength(0);
    const [full] = await f.store.listServerUseDays("2026-12-15");
    expect(full?.steps).toHaveLength(8);
    const stored = await f.store.listServerUseDays("2026-12-28");
    expect(stored).toMatchObject([
      { server: "agents", hosts: ["2"] },
      { server: "platform", hosts: ["1"] },
    ]);
  });

  it("then reads the day it had only in part, and the new one", async () => {
    const f = setup("2026-12-28T11:00:00Z");
    f.add("1", "platform-a", "2026-12-01T00:00:00Z");
    await f.save();
    f.asked.length = 0;
    f.setNow("2026-12-29T11:00:00Z");
    expect(await f.save()).toBeNull();
    expect(f.asked).toEqual([
      { id: "1", from: "2026-12-28T05:00:00.000Z", to: "2026-12-29T05:00:00.000Z" },
      { id: "1", from: "2026-12-29T05:00:00.000Z", to: "2026-12-29T11:00:00.000Z" },
    ]);
  });

  it("keeps every server of a day on which one came and went twice, read every two hours (D-672)", async () => {
    const f = setup("2026-12-28T11:00:00Z");
    f.add("1", "platform-a", "2026-12-01T00:00:00Z");
    f.add("2", "agents-a", "2026-12-28T08:00:00Z");
    await f.save();
    f.remove("2", "2026-12-28T12:30:00Z");
    f.setNow("2026-12-28T13:00:00Z");
    await f.save();
    f.add("3", "agents-b", "2026-12-28T14:00:00Z");
    f.setNow("2026-12-28T17:00:00Z");
    await f.save();
    f.remove("3", "2026-12-28T18:30:00Z");
    f.setNow("2026-12-29T11:00:00Z");
    expect(await f.save()).toBeNull();
    const days = await f.store.listServerUseDays("2026-12-28");
    const agents = days.filter(({ server }) => server === "agents");
    expect(agents).toMatchObject([{ day: "2026-12-28", hosts: ["2", "3"] }]);
  });

  it("keeps the whole day when a server was replaced after the last reading (D-650)", async () => {
    const f = setup("2026-12-26T11:00:00Z");
    f.add("1", "platform-a", "2026-12-01T00:00:00Z");
    await f.save();
    f.add("2", "platform-b", "2026-12-27T04:00:00Z");
    f.remove("1", "2026-12-27T04:07:00Z");
    f.setNow("2026-12-27T11:00:00Z");
    expect(await f.save()).toBeNull();
    const [replaced, after] = await f.store.listServerUseDays("2026-12-26");
    expect(replaced?.hosts).toEqual(["1", "2"]);
    expect(replaced?.steps).toHaveLength(8);
    expect(after).toMatchObject({ day: "2026-12-27", hosts: ["2"] });
    // The old one is gone from the next readings.
    f.asked.length = 0;
    f.setNow("2026-12-28T11:00:00Z");
    await f.save();
    expect(new Set(f.asked.map(({ id }) => id))).toEqual(new Set(["2"]));
  });
});

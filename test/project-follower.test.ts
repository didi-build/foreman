// Seam: the service's follower of new projects (ADR 0139) over a store and a runner's flow that are
// stand-ins, with a clock the test moves. What it does over HTTP is in test/app-chat.test.ts.
import { expect, it } from "vitest";

import { createProjectFollower } from "../src/app-server/project-follower.ts";
import type { FollowedTap } from "../src/adapters/store-postgres/project-taps.ts";
import type { ProjectEvent } from "../src/core/project-proposals.ts";
import { createLogger } from "../src/service-kit/logger.ts";

const MINUTE = 60_000;

/** Follows one tap. `happens` says what the runner writes down at each minute. */
async function follow(
  happens: Record<number, ProjectEvent["kind"]>,
  over: { failsAt?: number } = {},
) {
  let time = 0;
  const starts: number[] = [];
  const threads: string[] = [];
  const events: ProjectEvent[] = [];
  const minute = () => Math.floor(time / MINUTE);
  const follower = createProjectFollower({
    store: {
      async readFollowedTaps(): Promise<FollowedTap[]> {
        if (minute() === over.failsAt) throw new Error("the database is away");
        for (const [at, kind] of Object.entries(happens))
          if (Number(at) <= minute() && !events.some((event) => event.kind === kind))
            events.push({
              try: 1,
              kind,
              reason: kind === "stopped" ? "too_slow" : null,
              at: new Date(time),
            });
        const tap = { messageId: "m1", tries: 1, events: [...events] };
        return [{ tap, hasThread: threads.length > 0 }];
      },
      openFirstThread: async (id) => void threads.push(id),
    },
    startRunner: async () => void starts.push(minute()),
    onThread: () => {},
    now: () => new Date(time),
    async wait(ms) {
      time += ms;
      if (minute() > 200) follower.stop();
    },
    logger: createLogger("test", () => {}),
  });
  follower.follow();
  await follower.settled();
  return { starts, threads, endedAt: minute() };
}

it("opens the thread once, starts the runner again, and ends with the site", async () => {
  expect(await follow({ 1: "recorded", 7: "site" })).toEqual({
    starts: [3, 6],
    threads: ["m1"],
    endedAt: 7,
  });
});

it("ends when the try stopped", async () => {
  expect(await follow({ 4: "stopped" })).toEqual({
    starts: [3],
    threads: [],
    endedAt: 4,
  });
});

it("starts the runner five more times at most, and goes on after an error", async () => {
  const { starts, endedAt } = await follow({}, { failsAt: 1 });
  expect(starts).toEqual([3, 6, 10, 20, 40]);
  expect(endedAt).toBeGreaterThan(200);
});

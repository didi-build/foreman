// Sees a project through after Didi's tap on "Create project" (ADR 0139). It opens the first plan's
// thread once the project is recorded, and starts the runner's flow again a few times, since the web
// address and the site come minutes after the form. The runner's reconcile pass is the safety net.
import type { ChatStore } from "../adapters/store-postgres/chat-store.ts";
import type { Logger } from "../service-kit/logger.ts";
import { isMade, isRecorded, stopOf } from "../core/project-proposals.ts";

/** When the flow starts again after a tap. Each start is a Windmill run (D-164). */
const START_AGAIN_MS = [3, 6, 10, 20, 40].map((minutes) => minutes * 60_000);

const LOOK_MS = 5_000;
/** A project that is still not done after an hour waits for the reconcile pass. */
const SLOW_AFTER_MS = 60 * 60_000;
const SLOW_LOOK_MS = 60_000;

export interface FollowerOptions {
  store: Pick<ChatStore, "readFollowedTaps" | "openFirstThread">;
  startRunner(): Promise<void>;
  /** The thread waits for Product's first turn. */
  onThread(threadId: string): void;
  now: () => Date;
  wait(ms: number): Promise<void>;
  logger: Logger;
}

export interface ProjectFollower {
  /** Follows the taps from now on, until there is nothing left to see through. */
  follow(): void;
  /** Ends when it follows nothing. */
  settled(): Promise<void>;
  stop(): void;
}

export function createProjectFollower(options: FollowerOptions): ProjectFollower {
  const { store, startRunner, onThread, now, wait, logger } = options;
  let since = 0;
  let startsLeft: number[] = [];
  let following: Promise<void> | null = null;
  let stopped = false;
  /** Goes up with each call of `follow`, so a tap kept during a look is not missed. */
  let calls = 0;

  /** Opens the threads that can be opened. False when no project is being made. */
  async function look(): Promise<boolean> {
    let isMaking = false;
    for (const { tap, hasThread } of await store.readFollowedTaps()) {
      if (!hasThread && isRecorded(tap)) {
        await store.openFirstThread(tap.messageId, now());
        onThread(tap.messageId);
      }
      isMaking ||= isMade(tap) ? false : stopOf(tap) === null;
    }
    return isMaking;
  }

  async function run(): Promise<void> {
    while (!stopped) {
      const elapsed = now().getTime() - since;
      const seen = calls;
      try {
        const isMaking = await look();
        if (!isMaking && calls === seen) break;
        const [next] = startsLeft;
        if (next !== undefined && elapsed >= next) {
          startsLeft = startsLeft.filter((ms) => ms > elapsed);
          await startRunner();
        }
      } catch (error) {
        logger.warn("a new project could not be followed", {
          errorType: error instanceof Error ? error.name : typeof error,
        });
      }
      await wait(elapsed < SLOW_AFTER_MS ? LOOK_MS : SLOW_LOOK_MS);
    }
    following = null;
  }

  return {
    follow() {
      calls += 1;
      since = now().getTime();
      startsLeft = START_AGAIN_MS;
      if (!stopped) following ??= run();
    },
    settled: async () => {
      await following;
    },
    stop() {
      stopped = true;
    },
  };
}

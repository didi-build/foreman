import assert from "node:assert/strict";
import { test } from "node:test";

import { tomorrowsRuns, type Run } from "../src/runs.ts";
import { readSecret } from "../src/secrets.ts";

const run = (id: string, startsAt: string): Run => ({
  id,
  title: "Sunday run",
  startsAt: new Date(startsAt),
  meetingPoint: "The old mill",
  signedUp: [],
});

test("only tomorrow's runs are found", () => {
  const runs = [run("a", "2026-12-30T09:00:00Z"), run("b", "2026-12-31T09:00:00Z")];
  const found = tomorrowsRuns(runs, new Date("2026-12-30T20:00:00Z"));
  assert.deepEqual(
    found.map(({ id }) => id),
    ["b"],
  );
});

test("a secret that is not set is named", () => {
  assert.throws(() => readSecret("DATABASE_URL", {}), /DATABASE_URL is not set/);
});

import { describe, expect, it } from "vitest";

import { createLogger } from "../service-kit/logger.ts";
import {
  addUse,
  emptyUse,
  parseServedUseLog,
  SERVED_USE_MESSAGE,
  servedUseFields,
  type ServedUse,
} from "./served-use.ts";

// Unit: the use line's format and its parser (D-619), written by the proxy's own logger.

const RUN_ID = "run-use-test";
const TOKENS = {
  uncachedInput: 200,
  cachedInput: 4800,
  cacheWriteInput: 5,
  output: 40,
};

function useLine(use: ServedUse, runId = RUN_ID): string {
  let line = "";
  createLogger("egress-proxy", (written) => (line = written)).info(SERVED_USE_MESSAGE, {
    runId,
    ...servedUseFields(use),
  });
  return line;
}

const once = addUse(emptyUse(), TOKENS);
const twice = addUse(once, TOKENS);

describe("the use line (unit: D-619)", () => {
  it("adds up each request, one whose use is not known included", () => {
    expect(addUse(twice, null)).toEqual({
      requests: 3,
      uncachedInput: 400,
      cachedInput: 9600,
      cacheWriteInput: 10,
      output: 80,
    });
  });

  it("reads the newest line, past a cut first line and lines of other kinds", () => {
    const log = [useLine(once).slice(30), useLine(once), useLine(twice), "{}", "text"];
    expect(parseServedUseLog(log.join("\n"), RUN_ID)).toEqual(twice);
  });

  it.each<[string, string | null]>([
    ["no log", null],
    ["a log without the line", "{}"],
    ["another run's line", useLine(once, "run-other")],
    [
      "a malformed newest line, never the older one",
      `${useLine(once)}\n${useLine({ ...twice, output: -1 })}`,
    ],
  ])("gives null for %s", (_label, log) => {
    expect(parseServedUseLog(log, RUN_ID)).toBeNull();
  });
});

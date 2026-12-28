import { describe, expect, it } from "vitest";
import { outcomeOfAll, workOutcome } from "./plan-waits.ts";

const states = (...all: string[]) => all.map((state) => ({ state }));

describe("how work stands (ADR 0135, D-632)", () => {
  it.each([
    ["an idea that is not split yet", "plan_accepted", [], "open"],
    ["one with an item to go", "handed_off", ["done", "in_review"], "open"],
    ["one whose items are all done", "handed_off", ["done", "done"], "done"],
    [
      "one whose other items were cancelled",
      "handed_off",
      ["done", "cancelled"],
      "done",
    ],
    ["one whose items were all cancelled", "handed_off", ["cancelled"], "ended"],
    ["a rejected idea", "rejected", [], "ended"],
    ["a parked idea", "parked", [], "ended"],
  ])("%s", (_what, state, items, expected) => {
    expect(workOutcome({ state }, states(...items))).toBe(expected);
  });

  it("is done for several once all are, and ended as soon as one is", () => {
    expect(outcomeOfAll([])).toBe("done");
    expect(outcomeOfAll(["done", "done"])).toBe("done");
    expect(outcomeOfAll(["done", "open"])).toBe("open");
    expect(outcomeOfAll(["done", "open", "ended"])).toBe("ended");
  });
});

import { describe, expect, it } from "vitest";
import { marksOf, outcomeOfAll, withMarks, workOutcome } from "./plan-waits.ts";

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

  it.each([
    ["already done", { workId: "w", mark: "already_done" }, "open", "done"],
    ["won't do", { workId: "w", mark: "wont_do" }, "open", "ended"],
    [
      "archived with its project",
      { projectId: "p", mark: "archived" },
      "open",
      "ended",
    ],
    ["archived once it was done", { projectId: "p", mark: "archived" }, "done", "done"],
    ["another plan's mark", { workId: "x", mark: "wont_do" }, "open", "open"],
  ] as const)("goes by Didi's marks: %s", (_what, over, outcome, expected) => {
    const mark = { workId: null, projectId: null, reason: "", at: new Date(0) };
    const marks = marksOf([{ ...mark, ...over }]);
    expect(withMarks(outcome, { id: "w", projectId: "p" }, marks)).toBe(expected);
  });

  it("is done for several once all are, and ended as soon as one is", () => {
    expect(outcomeOfAll([])).toBe("done");
    expect(outcomeOfAll(["done", "done"])).toBe("done");
    expect(outcomeOfAll(["done", "open"])).toBe("open");
    expect(outcomeOfAll(["done", "open", "ended"])).toBe("ended");
  });
});

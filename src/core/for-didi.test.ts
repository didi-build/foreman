// Seam: reading what the team writes for Didi (unit, ADR 0133, D-621).
import { describe, expect, it } from "vitest";

import { FOR_DIDI_CHARS, readForDidi, type ForDidi } from "./for-didi.ts";

const ASKED: ForDidi = {
  question: "Should search find archived notes?",
  why: "The plan does not say.",
  suggestion: "Leave them out.",
  stop: false,
};

describe("what the team writes for Didi", () => {
  it("is read as given, without the space around it", () => {
    expect(readForDidi({ ...ASKED, why: ` ${ASKED.why}\n` })).toEqual(ASKED);
  });

  it("is cut to what the card takes", () => {
    const read = readForDidi({ ...ASKED, question: "a".repeat(500) });
    expect(read?.question).toHaveLength(FOR_DIDI_CHARS.question);
    expect(read?.question.endsWith("…")).toBe(true);
  });

  it.each([
    ["nothing", null],
    ["a list", []],
    ["a blank question", { ...ASKED, question: " " }],
    ["no suggestion", { ...ASKED, suggestion: undefined }],
    ["a stop that is no yes or no", { ...ASKED, stop: "no" }],
    ["a field nobody asked for", { ...ASKED, id: "n1" }],
  ])("is not %s", (_what, value) => {
    expect(readForDidi(value)).toBeNull();
  });
});

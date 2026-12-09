// Unit seam: the Messages API image's check of QA's visual comparison answer (D-524), with QA's
// answer schema as its bot file gave it before D-550 took it out (test/qa-visual-legacy.ts;
// slice 6 removes this check) and labels made the runner's way. The image runs it on the final
// text before it hands the answer over, so the rule it returns is the one the runner would refuse
// it for.
import { describe, expect, it } from "vitest";

import { LEGACY_QA_VISUAL_SCHEMA } from "../../../test/qa-visual-legacy.ts";
import { visualImageLabels } from "../../core/visual-comparison-answer.ts";
import {
  cleanVisualAnswer,
  NOT_JSON,
  visualAnswerProblem,
} from "./visual-comparison-answer.ts";

const SECRET = "secret-value-not-real-0123456789";
const schema = LEGACY_QA_VISUAL_SCHEMA;
const pair = { component: "status-button", variant: "Default" };
const images = visualImageLabels(1, pair).map((label) => ({ label }));
const finding = { what: "The label is bold.", specLine: "Labels are regular weight." };
const answer = (components: unknown[], extra = {}) =>
  JSON.stringify({ components, ...extra });
const check = (text: string, labels = images) =>
  visualAnswerProblem(text, { secrets: [SECRET], schema, images: labels });

describe("visualAnswerProblem", () => {
  it("reads an answer the runner would read as usable", () => {
    expect(
      check(answer([{ ...pair, result: "differs", findings: [finding] }])),
    ).toBeNull();
    expect(check(answer([{ ...pair, result: "match", findings: [] }]))).toBeNull();
  });

  it("names the first rule broken: not JSON, then the schema, then the runner's own rules", () => {
    expect(check("{not json")).toBe(NOT_JSON);
    expect(check(answer([{ ...pair, result: "same", findings: [] }]))).toMatch(
      /result/,
    );
    expect(check(answer([{ ...pair, result: "differs", findings: [] }]))).toBe(
      "components[0]: differs needs 1 to 10 findings",
    );
    expect(check(answer([]))).toBe("the answer leaves out a compared pair");
    // Worded as the rule, not the fault: "a match lists no findings" read as the fault, and a
    // model's second try repeated it (D-524, docs/costs.md section 7).
    expect(check(answer([{ ...pair, result: "match", findings: [finding] }]))).toBe(
      "components[0]: a match must have no findings",
    );
  });

  it("never quotes what the model wrote", () => {
    const problem = check(answer([{ ...pair, result: SECRET, findings: [] }]));
    expect(problem).not.toBeNull();
    expect(problem).not.toContain(SECRET);
  });

  it("leaves the pair check to the runner when the labels name no pair, keeping the schema check", () => {
    const unnamed = [{ label: "Image 1: the approved option" }];
    expect(check(answer([]), unnamed)).toBeNull();
    expect(
      check(answer([{ ...pair, result: "same", findings: [] }]), unnamed),
    ).not.toBeNull();
  });
});

describe("cleanVisualAnswer", () => {
  it("removes credential values and cuts the out-of-scope findings back to their bounds", () => {
    const cleaned = cleanVisualAnswer(
      answer([{ ...pair, result: "match", findings: [] }], {
        outOfScopeFindings: [{ title: " Leak ", detail: ` saw ${SECRET} ` }],
      }),
      [SECRET],
    );
    expect(JSON.stringify(cleaned)).not.toContain(SECRET);
    expect(cleaned).toMatchObject({
      structured: { outOfScopeFindings: [{ title: "Leak" }] },
    });
  });

  it("names a final text that is not JSON", () => {
    expect(cleanVisualAnswer("not json", [])).toEqual({ problem: NOT_JSON });
  });
});

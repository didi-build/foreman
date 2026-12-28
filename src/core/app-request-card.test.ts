// Seam: what a request's card says and which buttons it offers, by subject (unit, ADR 0133).
import { describe, expect, it } from "vitest";

import { appAnswerProblem } from "./app-answers.ts";
import { appRequestCard, type AskedRequest } from "./app-request-card.ts";
import { inTeamWords } from "./team-words.ts";
import type { ForDidi } from "./for-didi.ts";
import type { GateKind, Json } from "./store.ts";

const asked = (kind: GateKind, topicKey: string, payload: Json = {}): AskedRequest => ({
  kind,
  topicKey,
  payload,
});

const card = (request: AskedRequest) => appRequestCard(request, "Ready?", true);
const labels = (request: AskedRequest) =>
  card(request).choices.map(({ label }) => label);

const FOR_DIDI: ForDidi = {
  question: "Should search find archived notes?",
  why: "The plan does not say, and it changes what people see.",
  suggestion: "Leave them out. The Council thinks few people look for them.",
  stop: false,
};

/** One request of every subject the app answers. */
const SUBJECTS: [name: string, request: AskedRequest, labels: string[]][] = [
  ["stuck work", asked("escalation", "escalation:n"), ["Try again", "Stop this work"]],
  [
    "a refused key",
    asked("escalation", "escalation:n", { refusedRunId: "r", provider: "deepinfra" }),
    ["Run it again", "Stop this work"],
  ],
  [
    "the team's own question",
    asked("escalation", "escalation:n", { forDidi: { ...FOR_DIDI } }),
    ["Do that", "Do something else", "Stop this work"],
  ],
  [
    "work the team would give up",
    asked("escalation", "escalation:n", { forDidi: { ...FOR_DIDI, stop: true } }),
    ["Stop this work", "Go on"],
  ],
  ["a reversal", asked("escalation", "decision-reversed:d"), ["Tell the team"]],
  [
    "work that may be done already",
    asked("escalation", "still-needed:n"),
    ["Keep it", "Stop this work"],
  ],
  [
    "a finding that is gone",
    asked("escalation", "scanner-gone:n"),
    ["Keep it", "Stop this work"],
  ],
  [
    "an idea with no plan",
    asked("escalation", "council-plan:n"),
    ["Keep the idea", "Drop the idea"],
  ],
  [
    "a plan",
    asked("scope", "plan-approval:n"),
    ["Build it", "Change the plan", "Drop the idea"],
  ],
  ["held work", asked("scope", "hold-release:n"), ["Start it", "Stop this work"]],
  [
    "work the team would stop",
    asked("scope", "cancel-request:n"),
    ["Stop this work", "Keep it"],
  ],
  ["a step for Didi", asked("scope", "needs-didi:n"), ["Go ahead", "Stop this work"]],
  [
    "protected files",
    asked("privileged_path", "privileged-path:n"),
    ["Merge it", "Stop this work"],
  ],
  [
    "designs",
    asked("visual_approval", "visual-approval:n", { options: ["Cards", "Rows"] }),
    ["Cards", "Rows", "Ask for changes"],
  ],
  ["anything else", asked("scope", "new-subject:n"), ["Yes", "No"]],
];

describe("the card of a request", () => {
  it.each(SUBJECTS)("offers what fits %s", (_name, request, expected) => {
    expect(labels(request)).toEqual(expected);
  });

  it.each(SUBJECTS)("has only buttons that Foreman takes for %s", (_name, request) => {
    for (const { choice, options, defaultWords } of card(request).choices)
      expect(
        appAnswerProblem(request, {
          requestId: "r1",
          choice,
          options,
          words: defaultWords ?? "Smaller, please.",
        }),
      ).toBeNull();
  });

  it("asks the team's own question, and sends its suggestion as Didi's answer", () => {
    const shown = card(
      asked("escalation", "escalation:n", { forDidi: { ...FOR_DIDI } }),
    );
    expect(shown).toMatchObject({
      question: FOR_DIDI.question,
      why: FOR_DIDI.why,
      suggestion: "Leave them out. The team thinks few people look for them.",
    });
    expect(shown.choices[0]?.defaultWords).toBe(
      "Do what the team suggests: Leave them out. The team thinks few people look for them.",
    );
  });

  it("says why the team wants Didi's word on a plan, when it said so shortly", () => {
    const why = (reason: string) =>
      card(asked("scope", "plan-approval:n", { needsDidi: { needed: "yes", reason } }))
        .why;
    expect(why("The Council thinks this adds a feature.")).toBe(
      "The team thinks this adds a feature.",
    );
    expect(why("Long. ".repeat(100))).toMatch(/only with your yes/);
  });

  it("asks the recorded question, with no button, when Windmill answers it", () => {
    expect(
      appRequestCard(asked("spend", "needs-didi:n"), "Buy a font?", false),
    ).toMatchObject({ question: "Buy a font?", choices: [] });
  });
});

describe("the team's name", () => {
  it.each([
    ["The Council could not decide.", "The team could not decide."],
    ["Ask the Council's chair.", "Ask the team's chair."],
    ["A Council run ended.", "A team run ended."],
    ["See src/core/council.ts", "See src/core/council.ts"],
  ])("turns %j into %j", (text, expected) => {
    expect(inTeamWords(text)).toBe(expected);
  });
});

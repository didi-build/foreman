// Seam: which requests the app answers, what it shows of one and how an answer is read (unit).
import { describe, expect, it } from "vitest";

import {
  appAnswerProblem,
  appRequestDetails,
  MAX_ANSWER_CHARS,
  readAppAnswer,
  type AppAnswer,
} from "./app-answers.ts";
import { ANSWER_PROBLEMS } from "./approvals.ts";
import type { GateKind } from "./store.ts";

const ANSWER: AppAnswer = {
  requestId: "r1",
  choice: "approve",
  options: [],
  words: "",
};

describe("reading an answer", () => {
  it("keeps Didi's words as typed", () => {
    const answer = { ...ANSWER, words: "  Go on.\n" };
    expect(readAppAnswer({ ...answer, extra: 1 })).toEqual(answer);
  });

  it.each([
    ["no request", { requestId: undefined }],
    ["an unknown choice", { choice: "Approve" }],
    ["options that are no names", { options: [1] }],
    ["no list of options", { options: "a" }],
    ["no words field", { words: null }],
    ["words past the limit", { words: "a".repeat(MAX_ANSWER_CHARS + 1) }],
  ])("refuses %s", (_what, over) => {
    expect(readAppAnswer({ ...ANSWER, ...over })).toBeNull();
  });
});

describe("whether a request can take an answer", () => {
  const problem = (kind: GateKind, over: Partial<AppAnswer> = {}) =>
    appAnswerProblem({ kind, payload: {} }, { ...ANSWER, ...over });

  it("keeps the approval page's rules", () => {
    expect(problem("scope")).toBeNull();
    expect(problem("scope", { choice: "reject" })).toBe(
      ANSWER_PROBLEMS.rejectNeedsFeedback,
    );
    expect(problem("escalation")).toBe(ANSWER_PROBLEMS.approveQuestionNeedsFeedback);
    expect(problem("escalation", { words: "Go on" })).toBeNull();
  });

  it.each<GateKind>([
    "new_credentials",
    "drop_data",
    "dns",
    "pii_access",
    "spend",
    "send_message",
    "production_deploy",
    "playbook_rule",
  ])("leaves %s on Windmill", (kind) => {
    expect(problem(kind, { words: "Yes" })).toMatch(/Windmill/);
    expect(appRequestDetails({ kind, payload: {} }).answer).toBeNull();
  });
});

describe("what the app shows of a request", () => {
  it("shows a plan in full, and none of the record's ids", () => {
    const shown = appRequestDetails({
      kind: "scope",
      payload: {
        question: "The Council wrote this plan.",
        title: "Search",
        plan: "Add a search box.",
        productDirection: "Fast.",
        submissionId: "s-1",
      },
    });
    expect(shown).toEqual({
      answer: { options: [], approveNeedsWords: false },
      about: [
        { title: "The plan", text: "Add a search box." },
        { title: "Why", text: "Fast." },
      ],
      link: null,
    });
  });

  it("shows what the Council said, and that Approve needs words", () => {
    expect(
      appRequestDetails({
        kind: "escalation",
        payload: { councilNote: "We cannot decide.", reason: " " },
      }),
    ).toMatchObject({
      answer: { approveNeedsWords: true },
      about: [{ title: "What the team said", text: "We cannot decide." }],
    });
  });

  it("links a protected change to its pull request, with its files", () => {
    expect(
      appRequestDetails({
        kind: "privileged_path",
        payload: { repo: "example/notes", pr: 7, paths: [".github/a.yml", "b.sql"] },
      }),
    ).toMatchObject({
      about: [{ title: "The protected files", text: ".github/a.yml\nb.sql" }],
      link: { url: "https://github.com/example/notes/pull/7" },
    });
  });

  it("takes only a GitHub page as a link", () => {
    const link = (question: string) =>
      appRequestDetails({ kind: "visual_approval", payload: { question } }).link;
    expect(link("See https://github.com/example/notes/actions/runs/12.")?.url).toBe(
      "https://github.com/example/notes/actions/runs/12",
    );
    expect(link("See https://github.com.evil.example/a/b/c")).toBeNull();
  });

  it.each([null, "text", [1]])("shows nothing of a record that is %j", (payload) => {
    expect(appRequestDetails({ kind: "scope", payload })).toMatchObject({
      about: [],
      link: null,
    });
  });
});

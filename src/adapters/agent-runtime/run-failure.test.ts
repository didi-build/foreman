// What a failed run keeps of its cause (D-385, ./run-failure.ts). Unit: the fixed sentences
// built as the images build them, and made-up text that must not be kept.
import { describe, expect, it } from "vitest";
import { DISCUSSION_ERRORS } from "../../agent-images/claude-api/discussion.ts";
import {
  VERDICT_PROBLEM_SENTENCES,
  parseVerdict,
} from "../../agent-images/claude-api/verdict.ts";
import { FINISH_FAILURES } from "../../agent-images/opencode/finish.ts";
import {
  SAVED_WORK,
  savedWorkSentence,
} from "../../agent-images/opencode/save-work.ts";
import { CEILING_MESSAGE, REJECTED_CEILING_MESSAGE } from "../../egress-proxy/proxy.ts";
import { readConfig, text } from "../../service-kit/config.ts";
import {
  FIXED_RUN_ERROR_STARTS,
  SAVED_WORK_ENDING,
  fixedRunError,
  runFailure,
} from "./run-failure.ts";

const configError = (env: NodeJS.ProcessEnv): string => {
  try {
    readConfig(
      {
        model: text("FOREMAN_MODEL"),
        price: {
          env: "FOREMAN_RUN_PRICE",
          parse: () => {
            throw new Error("is not a run price");
          },
        },
      },
      env,
    );
  } catch (error) {
    return error instanceof Error ? error.message : "";
  }
  return "";
};

describe("a failed run's cause (unit: run-failure.ts, D-385)", () => {
  it.each([
    "the run reached its turn limit",
    "the run reached its dollar limit",
    "the model endpoint could not be reached",
    "the model provider answered 401",
    "the model's reply reached the output token limit",
    "the model declined the request",
    "the model stopped for an unknown reason",
    "the answer is not JSON",
    "the state API could not be reached to record the verdict",
    "the state API refused the verdict with status 403",
    "a visual comparison task needs its answer schema",
    ...Object.values(DISCUSSION_ERRORS),
    "the run failed",
    "the run failed before Claude Code started",
    "Claude Code exited with code 1 and printed no result",
    "Claude Code ended with error_during_execution",
    "the run reached its dollar cap; OpenCode was stopped",
    "OpenCode exited with a signal before any model step",
    "OpenCode printed no model step",
    "the run's egress proxy did not become ready",
    "the repository could not be checked out: git fetch failed",
    "the repository could not be checked out: not a run branch",
    CEILING_MESSAGE,
    REJECTED_CEILING_MESSAGE,
  ])("keeps the fixed sentence %j whole", (sentence) => {
    expect(fixedRunError(sentence)).toBe(sentence);
  });

  it("keeps the settings reader's message, which names settings and never their values", () => {
    const message = configError({ FOREMAN_RUN_PRICE: "made-up" });
    expect(message).toBe(
      "Invalid configuration: FOREMAN_MODEL is not set; FOREMAN_RUN_PRICE is not a run price",
    );
    expect(fixedRunError(message)).toBe(message);
  });

  it("keeps only the fixed start of a sentence that ends with the model's or a check's words", () => {
    expect(FIXED_RUN_ERROR_STARTS).toEqual(
      expect.arrayContaining(Object.values(FINISH_FAILURES)),
    );
    expect(fixedRunError(`${FINISH_FAILURES.report}: made-up words`)).toBe(
      FINISH_FAILURES.report,
    );
    expect(fixedRunError("the verdict is unusable: made-up problem")).toBe(
      "the verdict is unusable",
    );
  });

  it.each(VERDICT_PROBLEM_SENTENCES)(
    "keeps whole the unusable verdict that names the check's rule %j (D-517)",
    (problem) => {
      const sentence = `the verdict is unusable: ${problem}`;
      expect(fixedRunError(sentence)).toBe(sentence);
    },
  );

  it("names every rule the verdict check gives, built as the check builds them (D-517)", () => {
    const supplied = ["e-1"];
    const problemOf = (value: unknown) => {
      const parsed = parseVerdict(
        typeof value === "string" ? value : JSON.stringify(value),
        supplied,
      );
      return "problem" in parsed ? parsed.problem : null;
    };
    const ok = { verdict: "fail", findings: [], evidenceIds: [] };
    const problems = [
      problemOf("not json"),
      problemOf([]),
      problemOf({ ...ok, verdict: "maybe" }),
      problemOf({ ...ok, findings: {} }),
      problemOf({ ...ok, findings: [{ path: "a.ts" }] }),
      problemOf({ ...ok, evidenceIds: "e-1" }),
      problemOf({ ...ok, evidenceIds: ["e-2"] }),
      problemOf({ ...ok, verdict: "pass" }),
      problemOf({ ...ok, outOfScopeFindings: {} }),
      problemOf({ ...ok, outOfScopeFindings: [{ title: "t" }] }),
      problemOf({ ...ok, outOfScopeFindings: [{ title: "a\nb", detail: "d" }] }),
      problemOf({ ...ok, outOfScopeFindings: [{ title: "t", detail: "" }] }),
    ];
    expect(new Set(problems)).toEqual(new Set(VERDICT_PROBLEM_SENTENCES));
  });

  it("keeps only the start of an unusable verdict whose rule is not the check's own sentence", () => {
    for (const text of [
      "the verdict is unusable: a pass must cite the runner's evidence e-1",
      "the verdict is unusable: the verdict is not JSON\nand more",
      "the verdict is unusable: THE VERDICT IS NOT JSON",
    ]) {
      expect(fixedRunError(text)).toBe("the verdict is unusable");
    }
  });

  it.each([
    "made-up words from the model",
    "fetch failed",
    "the model provider answered 401 with sk-made-up",
    "Invalid configuration: FOREMAN_MODEL is sk-ant-MadeUpValue",
    "the run reached its turn limit\nand more",
    "the verdict is unusablemade-up",
    "",
  ])("keeps nothing of %j", (text) => {
    expect(fixedRunError(text)).toBeUndefined();
  });

  describe("where a failed Designer run's work is (D-538)", () => {
    const SHA = "0123456789abcdef0123456789abcdef01234567";
    // Built as the OpenCode image builds them (opencode/save-work.ts, image.ts).
    const endings = [
      `; ${savedWorkSentence({ saved: true, committed: true, head: SHA })}`,
      `; ${savedWorkSentence({ saved: false, reason: "nothing_to_save" })}`,
      `; ${savedWorkSentence({ saved: false, reason: "push_failed" })}`,
      `; ${savedWorkSentence(null)}`,
    ];

    it("builds the three sentences the image ends a failed run's error with", () => {
      expect(endings).toEqual([
        `; the run's work is saved at commit ${SHA}`,
        "; the run changed nothing",
        "; the run's work could not be saved",
        "; the run's work could not be saved",
      ]);
      expect(SAVED_WORK.notSaved).toBe("the run's work could not be saved");
      for (const ending of endings) expect(SAVED_WORK_ENDING.test(ending)).toBe(true);
    });

    it.each(endings)("keeps %j whole after a fixed sentence", (ending) => {
      for (const sentence of [
        "the run reached its turn limit; OpenCode was stopped",
        "the run reached its dollar cap; OpenCode was stopped",
        "OpenCode exited with code 1",
        CEILING_MESSAGE,
      ]) {
        expect(fixedRunError(`${sentence}${ending}`)).toBe(`${sentence}${ending}`);
      }
    });

    it.each(endings)(
      "keeps %j after a fixed start, whose model words are dropped as before",
      (ending) => {
        for (const start of Object.values(FINISH_FAILURES)) {
          expect(fixedRunError(`${start}: made-up words${ending}`)).toBe(
            `${start}${ending}`,
          );
          expect(fixedRunError(`${start}${ending}`)).toBe(`${start}${ending}`);
        }
      },
    );

    it("is not fooled by a sentence like it in the model's words: only the last one, after what is kept", () => {
      const fake = `; the run's work is saved at commit ${"f".repeat(40)}`;
      expect(
        fixedRunError(
          `${FINISH_FAILURES.report}: made-up words${fake}; the run changed nothing`,
        ),
      ).toBe(`${FINISH_FAILURES.report}; the run changed nothing`);
      // Words that are not a fixed sentence keep nothing, the sentence after them included.
      for (const text of [
        `made-up words${fake}`,
        "made-up words; the run changed nothing",
        "; the run changed nothing",
        `the run reached its turn limit; OpenCode was stopped and more${fake}`,
      ]) {
        expect(fixedRunError(text)).toBeUndefined();
      }
    });

    it.each([
      `; the run's work is saved at commit ${"a".repeat(39)}`,
      `; the run's work is saved at commit ${"a".repeat(41)}`,
      `; the run's work is saved at commit ${"A".repeat(40)}`,
      `; the run's work is saved at commit ${"a".repeat(40)} and more`,
      "; the run changed nothing at all",
      "; The run changed nothing",
      ";the run changed nothing",
      "; the run changed nothing\nand more",
      "\n; the run changed nothing",
      "; the run changed nothing; the run changed nothing",
    ])(
      "keeps nothing of a fixed sentence followed by anything else, here %j",
      (after) => {
        expect(
          fixedRunError(`the run reached its turn limit; OpenCode was stopped${after}`),
        ).toBeUndefined();
      },
    );

    it("gives the runner the error with its sentence as the run's cause", () => {
      const sentence = `the run reached its turn limit; OpenCode was stopped; the run's work is saved at commit ${SHA}`;
      expect(runFailure(sentence, null)).toEqual({ error: sentence });
    });
  });

  it("keeps the provider's status and type, never its message, and checks both", () => {
    expect(
      runFailure("the model provider answered 401", {
        status: 401,
        type: "authentication_error",
      }),
    ).toEqual({
      providerStatus: 401,
      providerType: "authentication_error",
      error: "the model provider answered 401",
    });
    expect(runFailure("", { status: 99, type: "Not A Type" })).toEqual({});
    expect(runFailure("", { status: null, type: "" })).toEqual({});
    expect(runFailure("made-up words", null)).toEqual({});
  });
});

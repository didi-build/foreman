import { describe, expect, it } from "vitest";

import type { ChatPlan } from "../core/chat.ts";
import type { TurnResult } from "../core/chat-forms.ts";
import type { ChatCase } from "./cases.ts";
import type { ChatExpected } from "./chat-cases.ts";
import { actsOf, judgeTurn } from "./chat-scoring.ts";
import { scoreAnswer } from "./scoring.ts";
import { allCases, runOfCase } from "./testing.ts";

const chatCases = allCases.filter((c): c is ChatCase => c.role === "chat");
const NO_PLAN: ChatPlan = { settled: [], draft: null, ready: false };

const expected = (over: Partial<ChatExpected> = {}): ChatExpected => ({
  does: [],
  doesNot: [],
  project: null,
  works: [],
  asks: [],
  changesUi: null,
  names: [],
  why: "",
  ...over,
});
const said = (over: Partial<TurnResult> = {}, text = "Fine."): TurnResult => ({
  entries: [{ kind: "persona", persona: "product", text, seen: 1 }],
  ...over,
});

describe("the chat's cases (unit: a turn read by the service's own check, ADR 0141)", () => {
  it("accepts every case's example as a right turn", () => {
    for (const c of chatCases) {
      const score = scoreAnswer(c, runOfCase(c), JSON.stringify(c.example), undefined);
      expect(score.code, c.id).toBe("as_expected");
    }
  });

  it("covers the main chat, and every persona in a thread", () => {
    const speakers = chatCases
      .filter((c) => c.input.thread !== null)
      .map((c) => runOfCase(c).speaker);
    expect(new Set(speakers)).toEqual(
      new Set(["product", "developer", "designer", "quality", "platform"]),
    );
    expect(chatCases.filter((c) => c.input.thread === null)).toHaveLength(5);
  });

  it("finds an answer unusable that the service would refuse", () => {
    const c = chatCases.find(({ id }) => id === "chat-developer-view") as ChatCase;
    const code = (text: string) => scoreAnswer(c, runOfCase(c), text, undefined).code;
    expect(code("Only words")).toBe("answer_rejected");
    expect(code('{"text": "5 MB", "ready": true}')).toBe("answer_rejected");
  });
});

describe("judging a turn (unit: what it did, and what it names)", () => {
  it("lists what a turn does beside speaking", () => {
    const settled = { persona: "product", text: "Only reading." } as const;
    const draft = {
      title: "Share",
      plan: "Build it.",
      productDirection: "For Didi.",
      changesUi: false,
    };
    const before = { ...NO_PLAN, settled: [{ ...settled, text: "Editing too." }] };
    expect(
      actsOf(said({ plan: { settled: [settled], draft, ready: true } }), before),
    ).toEqual(["settle", "unsettle", "write_plan", "call_ready"]);
    expect(actsOf(said(), NO_PLAN)).toEqual([]);
  });

  it.each<[string, Partial<ChatExpected>, TurnResult]>([
    ["missing_act", { does: ["open_thread"] }, said()],
    [
      "extra_act",
      { doesNot: ["open_thread"] },
      said({ openThread: { projectId: "a", title: "t", opening: "o" } }),
    ],
    [
      "wrong_target",
      { does: ["open_thread"], project: "b" },
      said({ openThread: { projectId: "a", title: "t", opening: "o" } }),
    ],
    ["missing_point", { names: [["5 mb", "limit"]] }, said()],
    ["as_expected", { names: [["5 mb", "limit"]] }, said({}, "The LIMIT is low.")],
  ])("says %s", (verdict, over, turn) => {
    expect(judgeTurn(expected(over), turn, NO_PLAN)).toBe(verdict);
  });
});

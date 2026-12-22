import { describe, expect, it } from "vitest";

import {
  chatPlanHash,
  chatTeam,
  hasOpenChoices,
  MAX_TURNS_PER_MESSAGE,
  nextTurn,
  NO_PLAN,
  notReadyBecause,
  type ChatEntry,
  type ChatPlanDraft,
} from "./chat.ts";
import { chatEvents, didi, failed, said, asked } from "./chat-testing.ts";

const next = (...entries: ChatEntry[]) => nextTurn(chatEvents(...entries));
const RETRY: ChatEntry = { kind: "retry" };

describe("who speaks next in a chat", () => {
  it("is nobody before Didi writes, and then Product", () => {
    expect(next()).toBeNull();
    expect(next(didi())).toEqual({ speaker: "product", last: false });
  });

  it("waits for Didi after Product has spoken", () => {
    expect(next(didi(), said("product", 1))).toBeNull();
  });

  it("is the persona who was asked, with who asked and why, and then Product again", () => {
    const start = [didi(), said("product", 1), asked("developer", "product", 1)];
    expect(next(...start)).toEqual({
      speaker: "developer",
      asked: { by: "product", reason: "a reason" },
      last: false,
    });
    expect(next(...start, said("developer", 3))?.speaker).toBe("product");
  });

  it("waits for Didi when a persona asks Didi something", () => {
    const question = { ...said("designer", 3), choices: { options: ["A", "B"] } };
    expect(
      next(didi(), said("product", 1), asked("designer", "product", 1), question),
    ).toBeNull();
  });

  it("answers a message Didi sent while a persona was writing", () => {
    // The reply was written from event 1 and stored behind Didi's second message.
    expect(next(didi(), didi(), said("product", 1))?.speaker).toBe("product");
    expect(
      next(didi(), didi(), said("product", 1), asked("quality", "product", 1))?.speaker,
    ).toBe("product");
    expect(next(didi(), didi(), said("product", 2))).toBeNull();
  });

  it("stops at a failed turn until Didi asks again or writes", () => {
    const start = [didi(), said("product", 1), asked("developer", "product", 1)];
    expect(next(...start, failed(3))).toBeNull();
    expect(next(...start, failed(3), RETRY)?.speaker).toBe("developer");
    expect(next(...start, failed(3), didi())?.speaker).toBe("product");
    // Didi wrote during the failed turn.
    expect(next(didi(), didi(), failed(1))?.speaker).toBe("product");
    expect(next(didi(), failed(1), RETRY, failed(3))).toBeNull();
  });

  it("ends a round of personas after a fixed number of turns", () => {
    const entries: ChatEntry[] = [didi()];
    let turns = 0;
    for (;;) {
      const turn = next(...entries);
      if (turn === null) break;
      expect(turn.last).toBe(turns === MAX_TURNS_PER_MESSAGE - 1);
      const other = turn.speaker === "product" ? "developer" : "product";
      entries.push(
        said(turn.speaker, entries.length),
        asked(other, turn.speaker, entries.length),
      );
      turns += 1;
    }
    expect(turns).toBe(MAX_TURNS_PER_MESSAGE);
    expect(next(...entries, didi())).toEqual({ speaker: "product", last: false });
  });
});

describe("a thread's team and questions", () => {
  it("names each persona once, first to join first", () => {
    const events = chatEvents(
      didi(),
      said("product", 1),
      asked("designer", "product", 1),
      said("designer", 3),
      said("product", 4),
    );
    expect(chatTeam(events)).toEqual(["product", "designer"]);
  });

  it("keeps a question open until Didi writes, not when a persona does", () => {
    const question = { ...said("product", 1), choices: { options: ["A", "B"] } };
    expect(hasOpenChoices(chatEvents(didi(), question))).toBe(true);
    expect(hasOpenChoices(chatEvents(didi(), question, said("quality", 2)))).toBe(true);
    expect(hasOpenChoices(chatEvents(didi(), question, didi()))).toBe(false);
  });
});

describe("a plan", () => {
  const draft: ChatPlanDraft = {
    title: "Search",
    plan: "Add a search box.",
    productDirection: "Find a note fast.",
    changesUi: false,
  };
  const heard = (...personas: ("developer" | "designer")[]) =>
    chatEvents(didi(), ...personas.map((persona) => said(persona, 1)));

  it("is ready only once the Developer has spoken, and the Designer for a UI change", () => {
    expect(notReadyBecause(null, heard("developer"))).toContain("no plan");
    expect(notReadyBecause(draft, heard("designer"))).toContain("Developer");
    expect(notReadyBecause(draft, heard("developer"))).toBeNull();
    const visible = { ...draft, changesUi: true };
    expect(notReadyBecause(visible, heard("developer"))).toContain("Designer");
    expect(notReadyBecause(visible, heard("developer", "designer"))).toBeNull();
  });

  it("has another hash when anything in it changes, and not for another key order", () => {
    const plan = { settled: [], draft, ready: true };
    const reordered = {
      ready: true,
      draft: Object.fromEntries(Object.entries(draft).reverse()) as never,
      settled: [],
    };
    expect(chatPlanHash(reordered)).toBe(chatPlanHash(plan));
    const hashes = [
      plan,
      { ...plan, ready: false },
      { ...plan, draft: { ...draft, plan: "Add a search box!" } },
      { ...plan, settled: [{ persona: "product" as const, text: "One box" }] },
      NO_PLAN,
    ].map(chatPlanHash);
    expect(new Set(hashes).size).toBe(hashes.length);
  });
});

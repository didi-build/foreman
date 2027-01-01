import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { appMessages } from "./app-chats.ts";
import { chatEvents, didi, said } from "./chat-testing.ts";
import { chatTranscript } from "./chat-text.ts";
import type { ChatEntry } from "./chat.ts";
import { drawingFrame, pageProblem, pickMessage, type Drawing } from "./drawings.ts";

const DRAWING: Drawing = {
  title: "Health on the Work page",
  height: 260,
  parts: [
    { name: "What is loudest", choices: ["Sentence", "Coral tile"], first: 1 },
    { name: "The others", choices: ["Tiles", "List"], first: 0 },
  ],
};
const drawn: ChatEntry = {
  ...said("designer", 1, "Shape it."),
  card: { kind: "drawing", drawing: DRAWING },
};
const picked = (messageId: string, choices: number[]): ChatEntry => ({
  ...didi("My pick"),
  pick: { messageId, choices },
});

describe("a drawing in a thread (ADR 0142)", () => {
  it("shows what Didi picked last, and whether a newer one took its place", () => {
    const cards = (...entries: ChatEntry[]) =>
      appMessages(chatEvents(...entries)).flatMap((message) =>
        message.kind === "persona" ? [message.card] : [],
      );
    expect(cards(didi(), drawn)).toEqual([
      { kind: "drawing", ...DRAWING, picked: null, replaced: false },
    ]);
    expect(
      cards(didi(), drawn, picked("event-2", [0, 0]), picked("event-2", [1, 1])),
    ).toMatchObject([{ picked: [1, 1], replaced: false }]);
    expect(cards(didi(), drawn, picked("event-2", [0, 0]), drawn)).toMatchObject([
      { picked: [0, 0], replaced: true },
      { picked: null, replaced: false },
    ]);
  });

  it("writes the pick in the drawing's own names, and refuses one that does not fit", () => {
    const events = chatEvents(didi(), drawn, drawn);
    const pick = (messageId: string, choices: number[]) =>
      pickMessage(events, { messageId, choices });
    expect(pick("event-3", [1, 0])).toEqual({
      text: "My pick for “Health on the Work page”:\nWhat is loudest: Coral tile\nThe others: Tiles",
    });
    expect(pick("event-2", [1, 0])).toBe("stale");
    expect(pick("event-1", [1, 0])).toBe("unknown");
    for (const choices of [[1], [1, 0, 0], [1, 2], [-1, 0]])
      expect(pick("event-3", choices), String(choices)).toBe("unknown");
  });

  it("tells the next persona what Didi can choose", () => {
    expect(chatTranscript(chatEvents(didi(), drawn))).toContain(
      "[drawing of Health on the Work page, which Didi shapes by choosing for each part: What is loudest (Sentence, Coral tile); The others (Tiles, List)]",
    );
  });

  it("is framed by a policy that allows our script only, before anything of the model's", () => {
    const frame = drawingFrame("<p>Mine</p>", DRAWING);
    expect(frame).toContain('data-theme="light" data-part-1="2" data-part-2="1"');
    expect(frame.indexOf("content-security-policy")).toBeLessThan(
      frame.indexOf("<p>Mine</p>"),
    );
    const script = /<script>([\s\S]*?)<\/script>/.exec(frame)?.[1] ?? "";
    const hash = createHash("sha256").update(script).digest("base64");
    expect(frame).toContain(`default-src 'none'`);
    expect(frame).toContain(`script-src 'sha256-${hash}'`);
  });

  it("refuses a page with anything that runs, loads or leads away", () => {
    expect(pageProblem("<style>p { color: red }</style><p>Fine</p>")).toBeNull();
    for (const tag of ["script", "META", "iframe", "form", "a", "link", "/body"])
      expect(pageProblem(`<p>x</p><${tag} x="1">`), tag).not.toBeNull();
  });
});

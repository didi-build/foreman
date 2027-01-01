// A drawing in a thread (ADR 0142): one large live picture of a screen, whose parts Didi shapes by
// tapping choices. Pure.
//
// A model writes the page, so it is untrusted (D-681). It is HTML and CSS only. The app draws the
// choices itself and tells the page which one is on, as `data-part-1="2"` on its root.
import { createHash } from "node:crypto";

import type { ChatEvent } from "./chat.ts";

/** The width every drawing is made for. The frame scales it to the phone. */
export const DRAWING_WIDTH = 375;

export interface DrawingPart {
  /** What Didi chooses here, such as "What is loudest". */
  name: string;
  choices: string[];
  /** The index of the choice it opens with. */
  first: number;
}

export interface Drawing {
  title: string;
  /** How tall the picture is at its own width, for the tallest combination. */
  height: number;
  parts: DrawingPart[];
}

/** Which choice is on for each part, by index. */
export interface DrawingPick {
  /** The message that holds the drawing. */
  messageId: string;
  choices: number[];
}

type DrawingEvent = Extract<ChatEvent, { kind: "persona" }> & {
  card: { kind: "drawing"; drawing: Drawing };
};

export const isDrawing = (event: ChatEvent): event is DrawingEvent =>
  event.kind === "persona" && event.card?.kind === "drawing";

/** What the app shows of a drawing. */
export interface AppDrawingCard extends Drawing {
  kind: "drawing";
  /** What Didi sent last, or null. */
  picked: number[] | null;
  /** Whether a newer drawing took its place. */
  replaced: boolean;
}

export function appDrawingCard(
  event: DrawingEvent,
  events: readonly ChatEvent[],
): AppDrawingCard {
  const picks = events.flatMap((other) =>
    other.kind === "didi" && other.pick?.messageId === event.id ? [other.pick] : [],
  );
  return {
    kind: "drawing",
    ...event.card.drawing,
    picked: picks.at(-1)?.choices ?? null,
    replaced: events.filter(isDrawing).at(-1)?.id !== event.id,
  };
}

/** Didi's message for a pick, or why there is none. */
export function pickMessage(
  events: readonly ChatEvent[],
  { messageId, choices }: DrawingPick,
): { text: string } | "unknown" | "stale" {
  const drawings = events.filter(isDrawing);
  const event = drawings.find(({ id }) => id === messageId);
  if (event === undefined) return "unknown";
  const { title, parts } = event.card.drawing;
  const picked = parts.flatMap(
    (part, index) => part.choices[choices[index] ?? -1] ?? [],
  );
  if (choices.length !== parts.length || picked.length !== parts.length)
    return "unknown";
  if (drawings.at(-1) !== event) return "stale";
  const lines = parts.map(({ name }, index) => `${name}: ${picked[index]}`);
  return { text: [`My pick for “${title}”:`, ...lines].join("\n") };
}

/** One line for the model that reads the thread. */
export const drawingLine = ({ title, parts }: Drawing): string =>
  `[drawing of ${title}, which Didi shapes by choosing for each part: ${parts
    .map(({ name, choices }) => `${name} (${choices.join(", ")})`)
    .join("; ")}]`;

/**
 * The only script in a frame. It takes nothing but the theme and the picks, and answers nothing.
 * `zoom` keeps the page at its own width on every phone.
 */
const SCRIPT = `(() => {
  const root = document.documentElement;
  const fit = () => { root.style.zoom = innerWidth / ${DRAWING_WIDTH}; };
  addEventListener("resize", fit);
  addEventListener("message", ({ source, data }) => {
    if (source !== parent || data === null || typeof data !== "object") return;
    for (const [name, value] of Object.entries(data))
      if (/^(theme|part-[1-9])$/.test(name)) root.setAttribute("data-" + name, String(value));
  });
  fit();
})();`;

const POLICY = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  `script-src 'sha256-${createHash("sha256").update(SCRIPT).digest("base64")}'`,
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/**
 * The page as the app puts it in a closed frame. The policy stands before anything of the model's,
 * and a policy can only be made stricter by what follows.
 */
export function drawingFrame(page: string, { parts }: Drawing): string {
  const picks = parts.map(
    ({ first }, index) => ` data-part-${index + 1}="${first + 1}"`,
  );
  return `<!doctype html>
<html lang="en" data-theme="light"${picks.join("")}>
<head>
<meta charset="utf-8">
<meta http-equiv="content-security-policy" content="${POLICY}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>html, body { margin: 0; overflow: hidden; } body { width: ${DRAWING_WIDTH}px; }</style>
<script>${SCRIPT}</script>
</head>
<body>
${page}
</body>
</html>
`;
}

/** What a page may not hold: what runs, loads, sends or leads away. The frame stops most of it too. */
const REFUSED =
  /<\s*\/?\s*(script|meta|link|base|iframe|frame|object|embed|form|a|html|head|body)\b/i;

/** Why a page cannot be shown, or null. */
export function pageProblem(page: string): string | null {
  const tag = REFUSED.exec(page)?.[1];
  return tag === undefined ? null : `the page holds a <${tag.toLowerCase()}> tag`;
}

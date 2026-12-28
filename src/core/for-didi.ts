// What the team writes for Didi when its answer on stuck work needs Didi (ADR 0133, D-621): one
// question, why it needs Didi, and what it would do. The Council's escalation answer carries it
// (contracts/bots/council.yaml), the runner keeps it on Didi's request, and the app's card shows it
// as data. It never decides which answers there are or what they do. Pure.
import type { Json } from "./store.ts";
import { cutStorable } from "./storable-text.ts";

export interface ForDidi {
  question: string;
  why: string;
  suggestion: string;
  /** Whether the suggestion is to stop the work. */
  stop: boolean;
}

/** The most of each text the card takes. The note holds the whole of it. */
export const FOR_DIDI_CHARS = { question: 160, why: 240, suggestion: 480 } as const;

const FIELDS = ["question", "why", "suggestion", "stop"];

/** Reads the four fields, each text cut to what the card takes. Null when it is not one. */
export function readForDidi(value: unknown): ForDidi | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).some((key) => !FIELDS.includes(key))) return null;
  const text = (key: keyof typeof FOR_DIDI_CHARS): string | null => {
    const given = fields[key];
    if (typeof given !== "string" || given.trim() === "") return null;
    const whole = given.trim();
    const most = FOR_DIDI_CHARS[key];
    return whole.length <= most ? whole : `${cutStorable(whole, most - 1)}…`;
  };
  const question = text("question");
  const why = text("why");
  const suggestion = text("suggestion");
  return question === null ||
    why === null ||
    suggestion === null ||
    typeof fields.stop !== "boolean"
    ? null
    : { question, why, suggestion, stop: fields.stop };
}

export const forDidiJson = ({ question, why, suggestion, stop }: ForDidi): Json => ({
  question,
  why,
  suggestion,
  stop,
});

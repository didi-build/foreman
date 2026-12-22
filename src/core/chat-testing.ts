// Made-up chat events for the tests of the chat's rules (./chat.ts).
import type { ChatEntry, ChatEvent } from "./chat.ts";
import type { PersonaId } from "./personas.ts";

/** The entries as stored events, numbered from 1 and one second apart. */
export const chatEvents = (...entries: ChatEntry[]): ChatEvent[] =>
  entries.map((entry, index) => ({
    ...entry,
    id: `event-${index + 1}`,
    seq: index + 1,
    at: new Date(Date.UTC(2026, 11, 22, 12, 0, index)),
  }));

export const didi = (text = "Hello") => ({ kind: "didi", text }) satisfies ChatEntry;

export const said = (persona: PersonaId, seen: number, text = `From ${persona}`) =>
  ({ kind: "persona", persona, text, seen }) satisfies ChatEntry;

export const asked = (persona: PersonaId, by: PersonaId, seen: number) =>
  ({ kind: "asked", persona, by, reason: "a reason", seen }) satisfies ChatEntry;

export const failed = (seen: number) =>
  ({ kind: "failed", failure: "unreachable", seen }) satisfies ChatEntry;

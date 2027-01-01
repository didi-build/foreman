// The chat's rules (ADR 0128): what a conversation holds, who speaks next, and what a persona's
// turn adds to it. Pure: no HTTP, database, clock or model.
//
// A conversation is a list of events that is only ever added to. Everything else follows from the
// list, so a service that restarts knows who still has to speak.
//
// `seen` on what a turn added is the last event its persona had read. A message Didi sends while a
// persona is writing comes after `seen`, so it is answered even though the reply lands behind it.
import { createHash } from "node:crypto";

import type { Drawing, DrawingPick } from "./drawings.ts";
import type { PersonaId } from "./personas.ts";
import type { ProjectProposal } from "./project-proposals.ts";
import { canonicalJson } from "./routing.ts";

/** The main chat's id. A thread's id is also the id of its piece of work. */
export const MAIN_CHAT = "main";

export type ChatCard =
  | { kind: "work"; workId: string }
  | { kind: "cost" }
  /** A project for Didi to create (ADR 0139). Only in the main chat. */
  | { kind: "newProject"; proposal: ProjectProposal }
  /** A live picture for Didi to shape (ADR 0142). Only in a thread. Its page is read apart. */
  | { kind: "drawing"; drawing: Drawing };

export interface ChatChoices {
  options: string[];
  /** The index of the option the persona would pick. */
  recommended?: number;
}

/** Why a turn gave no answer. Fixed codes, so no provider text reaches the app. */
export type ChatFailure =
  "unreachable" | "refused" | "no_model" | "unusable" | "too_long";

export type ChatEntry =
  /** `pick`: what Didi chose on a drawing. The text says the same. */
  | { kind: "didi"; text: string; pick?: DrawingPick }
  /** Didi asked for an answer again after a failed one. */
  | { kind: "retry" }
  | {
      kind: "persona";
      persona: PersonaId;
      text: string;
      choices?: ChatChoices;
      card?: ChatCard;
      seen: number;
    }
  /** `by` asked `persona` to speak. The first time, the persona joins. */
  | { kind: "asked"; persona: PersonaId; by: PersonaId; reason: string; seen: number }
  | { kind: "failed"; failure: ChatFailure; seen: number };

/** `seq` goes up with each event of every conversation. */
export type ChatEvent = ChatEntry & { id: string; seq: number; at: Date };

/** What a thread has settled so far and its plan. Each version is a whole one. */
export interface ChatPlan {
  settled: { persona: PersonaId; text: string }[];
  /** Null until Product has written one. */
  draft: ChatPlanDraft | null;
  /** Whether Product says it can be built as it stands. */
  ready: boolean;
}

export interface ChatPlanDraft {
  title: string;
  plan: string;
  productDirection: string;
  changesUi: boolean;
  /** The work that has to be done first (ADR 0135). Left out when there is none. */
  waitsOn?: string[];
}

export const NO_PLAN: ChatPlan = { settled: [], draft: null, ready: false };

/** The model calls that may follow one message from Didi. This stops a loop, not a costly chat. */
export const MAX_TURNS_PER_MESSAGE = 8;

export interface NextTurn {
  speaker: PersonaId;
  /** Why the speaker was asked, when another persona asked. */
  asked?: { by: PersonaId; reason: string };
  /** The last turn before Didi has to write again, so nobody else can be asked. */
  last: boolean;
}

/** The newest event that passes. `Array.findLast` is not in the language level used here. */
const newest = <E extends ChatEvent>(
  events: readonly ChatEvent[],
  passes: (event: ChatEvent) => event is E,
): E | undefined => [...events].reverse().find(passes);

const isDidis = (event: ChatEvent): event is ChatEvent & { kind: "didi" | "retry" } =>
  event.kind === "didi" || event.kind === "retry";

type TurnsEvent = Extract<ChatEvent, { kind: "persona" | "asked" }>;

const isTurns = (event: ChatEvent): event is TurnsEvent =>
  event.kind === "persona" || event.kind === "asked";

/** Who speaks next, or null when the conversation waits for Didi. */
export function nextTurn(events: readonly ChatEvent[]): NextTurn | null {
  const failed = events.at(-1);
  if (
    failed?.kind === "failed" &&
    !events.some((event) => isDidis(event) && event.seq > failed.seen)
  )
    return null;

  const lastDidi = newest(events, isDidis);
  if (lastDidi === undefined) return null;
  const turns = events.filter(
    ({ kind, seq }) => kind === "persona" && seq > lastDidi.seq,
  ).length;
  if (turns >= MAX_TURNS_PER_MESSAGE) return null;
  const last = turns === MAX_TURNS_PER_MESSAGE - 1;

  const added = newest(events, isTurns);
  if (added === undefined) return { speaker: "product", last };
  if (events.some((event) => event.kind === "didi" && event.seq > added.seen))
    return { speaker: "product", last };
  if (added.kind === "asked") {
    const { persona, by, reason } = added;
    return { speaker: persona, asked: { by, reason }, last };
  }
  // A question waits for Didi. Otherwise Product goes on after another persona's view.
  if (added.persona === "product" || added.choices !== undefined) return null;
  return { speaker: "product", last };
}

/** Everyone who has been in the thread, first to join first. */
export function chatTeam(events: readonly ChatEvent[]): PersonaId[] {
  return [...new Set(events.filter(isTurns).map(({ persona }) => persona))];
}

/** Whether a choice of Didi's is still open: nothing from Didi came after it. */
export function hasOpenChoices(events: readonly ChatEvent[]): boolean {
  const asked = newest(
    events,
    (event): event is Extract<ChatEvent, { kind: "persona" }> =>
      event.kind === "persona" && event.choices !== undefined,
  );
  return (
    asked !== undefined &&
    !events.some((event) => event.kind === "didi" && event.seq > asked.seq)
  );
}

/** What keeps a plan from being ready, as a phrase the persona hears, or null (D-573). */
export function notReadyBecause(
  draft: ChatPlanDraft | null,
  events: readonly ChatEvent[],
): string | null {
  if (draft === null) return "ready is true and there is no plan yet";
  const hasSpoken = (persona: PersonaId): boolean =>
    events.some((event) => event.kind === "persona" && event.persona === persona);
  if (!hasSpoken("developer"))
    return "ready is true and the Developer has not spoken yet";
  if (draft.changesUi && !hasSpoken("designer"))
    return "ready is true, the plan changes the UI, and the Designer has not spoken yet";
  return null;
}

/** The hash "Build it" names, so a tap approves exactly the plan Didi saw. */
export const chatPlanHash = (plan: ChatPlan): string =>
  createHash("sha256").update(canonicalJson(plan)).digest("hex");

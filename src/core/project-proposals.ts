// A new project from the chat (ADR 0139): what Product's card proposes, what Didi's tap on it may
// do, and how far the project is. Pure. What a project may be is the New project form's to say
// (./new-project.ts, ./project-entry.ts).
//
// Each tap is one try. The runner adds an event when a part of the project is there, and everything
// the app shows follows from the events.
import type { ChatEntry, ChatEvent } from "./chat.ts";
import { PROJECT_ZONE, type NewProjectRefusal } from "./new-project.ts";

/** What the card says, as Product filled it in. */
export interface ProjectProposal {
  slug: string;
  displayName: string;
  purpose: string;
  collectsPersonalData: boolean;
  objectStorage: boolean;
  /** The first plan's thread: its title, and Didi's own words. */
  idea: { title: string; opening: string };
}

/** The parts of a project, in the order the card shows them. */
export const PROJECT_PARTS = ["storage", "repository", "address", "site"] as const;
export type ProjectPart = (typeof PROJECT_PARTS)[number];

/** `recorded`: Foreman knows the project. `set_up`: the form did all it does. */
export type ProjectEventKind =
  "started" | ProjectPart | "recorded" | "set_up" | "stopped";

/** `no_setup`: the repository's own setup failed. `too_slow`: the site is still not there. */
export type StopReason = NewProjectRefusal | "no_setup" | "too_slow";

export interface ProjectEvent {
  try: number;
  kind: ProjectEventKind;
  /** Only for `stopped`. */
  reason: string | null;
  at: Date;
}

/** A tapped card. */
export interface ProjectTap {
  /** The message that holds the card. The first thread gets the same id. */
  messageId: string;
  tries: number;
  /** Oldest first. */
  events: ProjectEvent[];
}

const has = ({ events }: ProjectTap, kind: ProjectEventKind): boolean =>
  events.some((event) => event.kind === kind);

/** The events of the newest try. */
const ofThisTry = ({ tries, events }: ProjectTap): ProjectEvent[] =>
  events.filter((event) => event.try === tries);

export const isRecorded = (tap: ProjectTap): boolean => has(tap, "recorded");
export const isMade = (tap: ProjectTap): boolean => has(tap, "site");

/** Why the newest try stopped, or null while it goes on or once the site is there. */
export function stopOf(tap: ProjectTap): string | null {
  if (isMade(tap)) return null;
  return ofThisTry(tap).find(({ kind }) => kind === "stopped")?.reason ?? null;
}

/** How long a try that was started is left to the flow that started it. */
export const TRY_ALONE_MS = 15 * 60_000;

/** The site is there within minutes. After this long something went wrong. */
export const TOO_SLOW_MS = 60 * 60_000;

/** What the runner does next about a tap: run the form, look for what comes later, or nothing. */
export function nextForTap(tap: ProjectTap, now: Date): "create" | "look" | "wait" {
  const events = ofThisTry(tap);
  const is = (kind: ProjectEventKind) => events.some((event) => event.kind === kind);
  if (is("set_up") || is("stopped")) return isRecorded(tap) ? "look" : "wait";
  const started = events.filter(({ kind }) => kind === "started").at(-1);
  return started !== undefined && now.getTime() - started.at.getTime() < TRY_ALONE_MS
    ? "wait"
    : "create";
}

/** Whether the setup is over an hour old, for a try that has not stopped. */
export function isTooSlow(tap: ProjectTap, now: Date): boolean {
  const done = ofThisTry(tap).find(({ kind }) => kind === "set_up");
  return done !== undefined && now.getTime() - done.at.getTime() >= TOO_SLOW_MS;
}

/** The name belongs to something else, so only another name helps. */
const NAME_TAKEN: ReadonlySet<string> = new Set<StopReason>([
  "settings_file_taken",
  "record_taken",
  "existing_not_from_template",
  "existing_not_public",
  "existing_other_name",
  "name_in_use",
]);

/** The refusals that only mean Foreman is paused. The tap is kept, and nothing has stopped. */
export const HELD_REASONS: ReadonlySet<NewProjectRefusal> = new Set([
  "kill_switch",
  "switch_turned_on",
]);

type ProposalEvent = Extract<ChatEvent, { kind: "persona" }> & {
  card: { kind: "newProject"; proposal: ProjectProposal };
};

export const isProposal = (event: ChatEvent): event is ProposalEvent =>
  event.kind === "persona" && event.card?.kind === "newProject";

/** What a tap on a card comes to: the try to keep, or why there is none. */
export function tryOf(
  events: readonly ChatEvent[],
  taps: readonly ProjectTap[],
  messageId: string,
): number | "repeated" | "stale" | "unknown" {
  const proposals = events.filter(isProposal);
  if (!proposals.some(({ id }) => id === messageId)) return "unknown";
  const tap = taps.find((known) => known.messageId === messageId);
  if (tap === undefined) return proposals.at(-1)?.id === messageId ? 1 : "stale";
  const stop = stopOf(tap);
  if (stop === null) return "repeated";
  return NAME_TAKEN.has(stop) ? "stale" : tap.tries + 1;
}

/** What Product says in the main chat when the first plan's thread opens, with its card. */
export const firstThreadEntry = (threadId: string, seen: number): ChatEntry => ({
  kind: "persona",
  persona: "product",
  text: "I opened a thread for the first plan.",
  card: { kind: "work", workId: threadId },
  seen,
});

export const projectAddress = (slug: string): string => `${slug}.${PROJECT_ZONE}`;

/** The card as the app shows it. */
export interface AppProjectCard {
  kind: "newProject";
  name: string;
  purpose: string;
  address: string;
  holdsPersonalData: boolean;
  storesFiles: boolean;
  /**
   * `open`: waits for the tap. `replaced`: a newer card took its place. `making`: tapped.
   * `stopped`: `problem` says why.
   */
  state: "open" | "replaced" | "making" | "stopped" | "made";
  /** Empty until the tap. */
  steps: { title: string; done: boolean }[];
  problem: { text: string; canTryAgain: boolean } | null;
}

const partTitle = (part: ProjectPart, storesFiles: boolean): string =>
  ({
    storage: storesFiles ? "Database and photo storage" : "Database",
    repository: "Code repository",
    address: "Web address",
    site: "First version of the site",
  })[part];

export function appProjectCard(
  event: ProposalEvent,
  events: readonly ChatEvent[],
  taps: readonly ProjectTap[],
): AppProjectCard {
  const { proposal } = event.card;
  const tap = taps.find(({ messageId }) => messageId === event.id);
  const shown = {
    kind: "newProject",
    name: proposal.displayName,
    purpose: proposal.purpose,
    address: projectAddress(proposal.slug),
    holdsPersonalData: proposal.collectsPersonalData,
    storesFiles: proposal.objectStorage,
  } as const;
  if (tap === undefined) {
    const isNewest = events.filter(isProposal).at(-1)?.id === event.id;
    return {
      ...shown,
      state: isNewest ? "open" : "replaced",
      steps: [],
      problem: null,
    };
  }
  // The site answers at its address, so nothing is missing once it is there.
  const isDone = isMade(tap);
  const stop = stopOf(tap);
  const isTaken = stop !== null && NAME_TAKEN.has(stop);
  return {
    ...shown,
    state: isDone ? "made" : stop === null ? "making" : "stopped",
    steps: PROJECT_PARTS.map((part) => ({
      title: partTitle(part, proposal.objectStorage),
      done: isDone || has(tap, part),
    })),
    problem:
      stop === null
        ? null
        : {
            text: isTaken
              ? "This name is already taken. Tell Product another one."
              : "This did not finish. What is made is kept, and trying again does the rest.",
            canTryAgain: !isTaken,
          },
  };
}

/** The newest cards the main chat's model reads. */
const LISTED = 5;

/** How the proposed projects stand, a line for each card that is still of use. */
export const proposalLines = (
  events: readonly ChatEvent[],
  taps: readonly ProjectTap[],
): string[] =>
  events
    .filter(isProposal)
    .slice(-LISTED)
    .flatMap((event) => {
      const { name, address, state, problem } = appProjectCard(event, events, taps);
      const standing = {
        open: "waits for Didi to tap Create project",
        replaced: null,
        making: "Didi tapped Create project, and it is being made",
        stopped: `stopped: ${problem?.text ?? ""}`,
        made: "made",
      }[state];
      return standing === null ? [] : [`- ${name}, ${address}: ${standing}`];
    });

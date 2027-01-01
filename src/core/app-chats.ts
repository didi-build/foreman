// What the app shows of the chats (ADR 0128): each conversation's messages, and each thread as a
// piece of work with its plan card. Pure, as ./app-workspace.ts is.
import type { AppNeed, AppWork } from "./app-workspace.ts";
import {
  chatPlanHash,
  chatTeam,
  MAIN_CHAT,
  nextTurn,
  type ChatCard,
  type ChatChoices,
  type ChatEvent,
  type ChatFailure,
  type ChatPlan,
} from "./chat.ts";
import { appDrawingCard, isDrawing, type AppDrawingCard } from "./drawings.ts";
import type { PersonaId } from "./personas.ts";
import {
  appProjectCard,
  isProposal,
  type AppProjectCard,
  type ProjectTap,
} from "./project-proposals.ts";

/** One conversation as the store returns it. The main chat has no project. */
export interface ChatRecord {
  id: string;
  projectId: string | null;
  title: string;
  createdAt: Date;
  /** Oldest first. */
  events: ChatEvent[];
  plan: ChatPlan;
  /** 0 until something is settled or planned. */
  planVersion: number;
  /** What its model calls cost so far. */
  costUsd: number;
  /** Didi's tap on "Build it" (ADR 0129). After it the plan stays as it is. */
  build: {
    planVersion: number;
    hash: string;
    /** Didi said not to wait for the work the plan names (ADR 0135). */
    startedAnyway: boolean;
  } | null;
  /** The new projects Didi tapped (ADR 0139). Only in the main chat. */
  projectTaps: ProjectTap[];
}

/** A card as the app gets it. */
export type AppCard =
  | Exclude<ChatCard, { kind: "newProject" | "drawing" }>
  | AppProjectCard
  | AppDrawingCard;

/** The newest messages the app gets of each conversation. It asks for older ones when needed. */
export const NEWEST_MESSAGES = 60;

export type AppMessage =
  | { kind: "didi"; id: string; text: string }
  | {
      kind: "persona";
      id: string;
      persona: PersonaId;
      /** Empty when the message is only a card. */
      text: string;
      choices?: ChatChoices & { answered: boolean };
      card?: AppCard;
    }
  | { kind: "joined"; id: string; persona: PersonaId; reason: string }
  /** Only ever the last message: asking again replaces it. */
  | { kind: "failed"; id: string; failure: ChatFailure };

export interface AppConversation {
  messages: AppMessage[];
  /** Whether there are messages before these. */
  hasOlder: boolean;
  /** Who is writing right now. */
  typing: PersonaId | null;
}

/** Every message of a conversation, oldest first. */
export function appMessages(
  events: readonly ChatEvent[],
  projectTaps: readonly ProjectTap[] = [],
): AppMessage[] {
  const joined = new Set<PersonaId>(["product"]);
  const lastDidi = events.filter(({ kind }) => kind === "didi").at(-1)?.seq ?? 0;
  const waitsForDidi = nextTurn(events) === null;
  return events.flatMap((event, index): AppMessage[] => {
    const { id } = event;
    switch (event.kind) {
      case "didi":
        return [{ kind: "didi", id, text: event.text }];
      case "persona": {
        const { persona, text, choices, seq } = event;
        const card = isProposal(event)
          ? appProjectCard(event, events, projectTaps)
          : isDrawing(event)
            ? appDrawingCard(event, events)
            : event.card?.kind === "newProject" || event.card?.kind === "drawing"
              ? undefined
              : event.card;
        return [
          {
            kind: "persona",
            id,
            persona,
            text,
            ...(choices ? { choices: { ...choices, answered: lastDidi > seq } } : {}),
            ...(card ? { card } : {}),
          },
        ];
      }
      case "asked": {
        const { persona, reason } = event;
        if (joined.has(persona)) return [];
        joined.add(persona);
        return [{ kind: "joined", id, persona, reason }];
      }
      case "failed":
        return waitsForDidi && index === events.length - 1
          ? [{ kind: "failed", id, failure: event.failure }]
          : [];
      case "retry":
        return [];
    }
  });
}

export function appConversation(
  events: readonly ChatEvent[],
  projectTaps: readonly ProjectTap[] = [],
): AppConversation {
  const messages = appMessages(events, projectTaps);
  return {
    messages: messages.slice(-NEWEST_MESSAGES),
    hasOlder: messages.length > NEWEST_MESSAGES,
    typing: nextTurn(events)?.speaker ?? null,
  };
}

/** What a thread waits for from Didi, once nobody is writing in it. */
function needOf(chat: ChatRecord): AppNeed[] {
  if (chat.build !== null) return [];
  const last = chat.events.at(-1);
  if (last === undefined || nextTurn(chat.events) !== null) return [];
  const spoke = chat.events.filter((event) => event.kind === "persona").at(-1);
  return [
    {
      kind: chat.plan.ready ? "approval" : "question",
      id: chat.id,
      persona: spoke?.persona ?? "product",
      text: chat.plan.ready
        ? "Build it?"
        : last.kind === "failed"
          ? "The team could not answer. Try again?"
          : (spoke?.text ?? ""),
      since: last.at.toISOString(),
    },
  ];
}

/** A thread as a piece of work, until the runner has made its idea. */
export function threadWork(chat: ChatRecord & { projectId: string }): AppWork {
  const { id, projectId, title, events, plan, planVersion, costUsd } = chat;
  return {
    id,
    projectId,
    title: plan.draft?.title ?? title,
    stage: chat.build !== null ? "building" : plan.ready ? "ready" : "planning",
    working: nextTurn(events) !== null,
    team: chatTeam(events),
    steps: [],
    needs: needOf(chat),
    settled: plan.settled,
    plan:
      plan.draft === null
        ? null
        : {
            version: planVersion,
            hash: chatPlanHash(plan),
            plan: plan.draft.plan,
            productDirection: plan.draft.productDirection,
          },
    chatCostUsd: costUsd,
    // What it waits for is known only next to the other work (./app-workspace.ts).
    waitsOn: [],
    closed: null,
    canClose: true,
  };
}

/** A built thread and the work that came from it are one piece of work. */
export const withThread = (
  work: AppWork,
  thread: ChatRecord & { projectId: string },
): AppWork => {
  const { settled, plan, chatCostUsd, team } = threadWork(thread);
  return {
    ...work,
    stage: work.stage === "planning" ? "building" : work.stage,
    team: [...new Set([...team, ...work.team])],
    settled,
    plan,
    chatCostUsd,
  };
};

export const isThread = (
  chat: ChatRecord,
): chat is ChatRecord & { projectId: string } =>
  chat.id !== MAIN_CHAT && chat.projectId !== null;

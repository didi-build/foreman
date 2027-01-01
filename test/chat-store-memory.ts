// The chats' store in memory, for the chat service's tests. The one on Postgres is tested in
// test/db/chat-store.test.ts.
import { randomUUID } from "node:crypto";

import type { ChatCall, ChatStore } from "../src/adapters/store-postgres/chat-store.ts";
import type { ChatRecord } from "../src/core/app-chats.ts";
import { pickMessage } from "../src/core/drawings.ts";
import { chatPlanHash, MAIN_CHAT, NO_PLAN, type ChatEntry } from "../src/core/chat.ts";
import {
  firstThreadEntry,
  isMade,
  isProposal,
  tryOf,
} from "../src/core/project-proposals.ts";
import type { ProjectRecords } from "../src/core/project-records.ts";
import type { RoutingSettingValues } from "../src/core/routing.ts";

export interface MemoryChatStore extends ChatStore {
  chats: Map<string, ChatRecord>;
  /** The same for every project. */
  records: ProjectRecords;
  /** The drawings' pages, by message. */
  pages: Map<string, string>;
  calls: (ChatCall & { chatId: string })[];
  /** A conversation as it was before the service started. */
  put(id: string, projectId: string | null, ...entries: ChatEntry[]): void;
}

export function createMemoryChatStore(
  routing: RoutingSettingValues,
  now: () => Date,
): MemoryChatStore {
  const chats = new Map<string, ChatRecord>();
  const calls: MemoryChatStore["calls"] = [];
  const records: ProjectRecords = { summary: null, accepted: [], returned: [] };
  const pages: MemoryChatStore["pages"] = new Map();
  let seq = 0;

  function add(chatId: string, id: string, entry: ChatEntry, at: Date): void {
    seq += 1;
    chats.get(chatId)!.events.push({ ...entry, id, seq, at });
  }
  function put(id: string, projectId: string | null, ...entries: ChatEntry[]): void {
    chats.set(id, {
      id,
      projectId,
      title: id === MAIN_CHAT ? "Foreman" : "An idea",
      createdAt: now(),
      events: [],
      plan: NO_PLAN,
      planVersion: 0,
      costUsd: 0,
      build: null,
      projectTaps: [],
    });
    for (const entry of entries) add(id, randomUUID(), entry, now());
  }
  put(MAIN_CHAT, null);

  return {
    chats,
    pages,
    records,
    calls,
    put,
    listChatIds: async () => [...chats.keys()],
    readChat: async (id) => structuredClone(chats.get(id) ?? null),
    async addFromDidi(chatId, { id, ...entry }, at) {
      const chat = chats.get(chatId);
      if (chat === undefined) return "unknown";
      if (chat.events.some((event) => event.id === id)) return "repeated";
      add(chatId, id, entry, at);
      return "added";
    },
    async addPick(chatId, id, pick, at) {
      const chat = chats.get(chatId);
      if (chat === undefined) return "unknown";
      if (chat.events.some((event) => event.id === id)) return "repeated";
      const message = pickMessage(chat.events, pick);
      if (typeof message === "string") return message;
      if (chat.build !== null) return "stale";
      add(chatId, id, { kind: "didi", ...message, pick }, at);
      return "added";
    },
    readDrawingPage: async (messageId) => pages.get(messageId) ?? null,
    async addTurn(chatId, { entries, plan, thread, call }, at) {
      const chat = chats.get(chatId)!;
      for (const entry of entries) add(chatId, randomUUID(), entry, at);
      if (plan && chat.build === null)
        Object.assign(chat, { plan: plan.content, planVersion: plan.version });
      if (thread) {
        put(thread.id, thread.projectId, { kind: "didi", text: thread.opening });
        chats.get(thread.id)!.title = thread.title;
      }
      if (call) {
        calls.push({ ...call, chatId });
        chat.costUsd += call.costUsd;
      }
    },
    async addBuild(chatId, { planVersion, hash }) {
      const chat = chats.get(chatId);
      if (chat === undefined) return "unknown";
      if (chat.build !== null) return chat.build.hash === hash ? "repeated" : "stale";
      if (
        !chat.plan.ready ||
        chat.planVersion !== planVersion ||
        chatPlanHash(chat.plan) !== hash
      )
        return "stale";
      chat.build = { planVersion, hash, startedAnyway: false };
      return "added";
    },
    async addEarlyStart(chatId) {
      const build = chats.get(chatId)?.build;
      if (!build) return "unknown";
      if (build.startedAnyway) return "repeated";
      build.startedAnyway = true;
      return "added";
    },
    async addProjectTap(messageId) {
      const { events, projectTaps } = chats.get(MAIN_CHAT)!;
      const next = tryOf(events, projectTaps, messageId);
      if (typeof next === "string") return next;
      const known = projectTaps.find((tap) => tap.messageId === messageId);
      if (known) known.tries = next;
      else projectTaps.push({ messageId, tries: next, events: [] });
      return "added";
    },
    readFollowedTaps: async () =>
      structuredClone(chats.get(MAIN_CHAT)!.projectTaps)
        .map((tap) => ({ tap, hasThread: chats.has(tap.messageId) }))
        .filter(({ tap, hasThread }) => !hasThread || !isMade(tap)),
    async openFirstThread(messageId, at) {
      const { events } = chats.get(MAIN_CHAT)!;
      const event = events.filter(isProposal).find(({ id }) => id === messageId)!;
      const { idea, slug } = event.card.proposal;
      add(MAIN_CHAT, randomUUID(), firstThreadEntry(messageId, event.seen), at);
      put(messageId, `id-of-${slug}`, { kind: "didi", text: idea.opening });
      chats.get(messageId)!.title = idea.title;
    },
    readRoutingSettings: async () => routing,
    readProjectRecords: async () => structuredClone(records),
  };
}

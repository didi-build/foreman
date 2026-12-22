// The chats of Foreman's app (ADR 0128), for a connection in the factory_app role (migration 0049).
// Rows are only added. Each write to a conversation takes its lock first, so the order of `seq` is
// the order in which readers see the events, and no message can appear behind one already read.
import { randomUUID } from "node:crypto";
import type pg from "pg";

import type { ChatRecord } from "../../core/app-chats.ts";
import {
  chatPlanHash,
  MAIN_CHAT,
  NO_PLAN,
  type ChatEntry,
  type ChatEvent,
  type ChatPlan,
} from "../../core/chat.ts";
import type { PersonaId } from "../../core/personas.ts";
import {
  ROUTING_SETTINGS,
  type Route,
  type RoutingSettingValues,
} from "../../core/routing.ts";
import type { RunTokens } from "../../core/runs.ts";
import { storableJson, storableText } from "../../core/storable-text.ts";
import type { Json } from "../../core/store.ts";

/** The threads the app shows, newest first. */
export const MAX_THREADS = 40;

/** What a turn's model calls used. */
export interface ChatCall {
  persona: PersonaId;
  route: Pick<Route, "provider" | "model" | "tier">;
  requests: number;
  tokens: RunTokens;
  costUsd: number;
}

/** Everything one turn adds, stored together or not at all. */
export interface ChatTurn {
  entries: ChatEntry[];
  /** Set when the plan card changed. */
  plan?: { version: number; content: ChatPlan };
  /** A new thread, which starts with Didi's own words. */
  thread?: { id: string; projectId: string; title: string; opening: string };
  /** Null when no model was reached. */
  call: ChatCall | null;
}

export interface ChatStore {
  /** The main chat and the newest threads. */
  listChatIds(): Promise<string[]>;
  readChat(id: string): Promise<ChatRecord | null>;
  /**
   * Adds something of Didi's to a conversation. The app makes the id, so sending it again adds
   * nothing. `unknown` when there is no such conversation.
   */
  addFromDidi(
    chatId: string,
    entry: { kind: "didi"; id: string; text: string } | { kind: "retry"; id: string },
    at: Date,
  ): Promise<"added" | "repeated" | "unknown">;
  addTurn(chatId: string, turn: ChatTurn, at: Date): Promise<void>;
  readRoutingSettings(): Promise<RoutingSettingValues>;
}

type Query = Pick<pg.PoolClient, "query">;

/** The conversations as the app shows them, on a connection that may hold a snapshot. */
export async function readChats(
  client: Query,
  only: string | null = null,
): Promise<ChatRecord[]> {
  const { rows: chats } = await client.query<
    Pick<ChatRecord, "id" | "projectId" | "title" | "createdAt">
  >(
    `select id, project_id as "projectId", title, created_at as "createdAt"
     from factory.chats where $1::text is null or id = $1
     order by (id = $2) desc, created_at desc, id limit $3`,
    [only, MAIN_CHAT, MAX_THREADS + 1],
  );
  const ids = chats.map(({ id }) => id);
  const { rows: events } = await client.query<{
    chatId: string;
    id: string;
    seq: number;
    at: Date;
    kind: ChatEntry["kind"];
    body: Record<string, unknown>;
  }>(
    `select chat_id as "chatId", id, seq::float8 as seq, at, kind, body
     from factory.chat_messages where chat_id = any($1) order by seq`,
    [ids],
  );
  const { rows: plans } = await client.query<{
    chatId: string;
    version: number;
    content: ChatPlan;
  }>(
    `select distinct on (chat_id) chat_id as "chatId", version, content
     from factory.chat_plans where chat_id = any($1) order by chat_id, version desc`,
    [ids],
  );
  const { rows: costs } = await client.query<{ chatId: string; usd: number }>(
    `select chat_id as "chatId", sum(cost_usd)::float8 as usd
     from factory.chat_calls where chat_id = any($1) group by chat_id`,
    [ids],
  );
  const eventsOf = new Map<string, ChatEvent[]>(ids.map((id) => [id, []]));
  for (const { chatId, body, ...event } of events)
    eventsOf.get(chatId)?.push({ ...body, ...event } as ChatEvent);
  return chats.map((chat) => {
    const plan = plans.find(({ chatId }) => chatId === chat.id);
    return {
      ...chat,
      events: eventsOf.get(chat.id) ?? [],
      plan: plan?.content ?? NO_PLAN,
      planVersion: plan?.version ?? 0,
      costUsd: costs.find(({ chatId }) => chatId === chat.id)?.usd ?? 0,
    };
  });
}

/** Adds one event. Gives false when an event with that id is already there. */
async function addEvent(
  client: Query,
  chatId: string,
  id: string,
  { kind, ...body }: ChatEntry,
  at: Date,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `insert into factory.chat_messages (id, chat_id, kind, body, at)
     values ($1, $2, $3, $4, $5) on conflict (id) do nothing`,
    [id, chatId, kind, JSON.stringify(storableJson(body as Json)), at],
  );
  return rowCount === 1;
}

export function createChatStore(pool: pg.Pool): ChatStore {
  async function inTransaction<T>(
    chatId: string,
    work: (client: Query) => Promise<T>,
  ): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `chat ${chatId}`,
      ]);
      const result = await work(client);
      await client.query("commit");
      client.release();
      return result;
    } catch (error) {
      // The connection may be in an unknown state, so it is closed and not reused.
      client.release(true);
      throw error;
    }
  }

  return {
    async listChatIds() {
      const { rows } = await pool.query<{ id: string }>(
        `select id from factory.chats order by (id = $1) desc, created_at desc, id limit $2`,
        [MAIN_CHAT, MAX_THREADS + 1],
      );
      return rows.map(({ id }) => id);
    },

    async readChat(id) {
      return (await readChats(pool, id))[0] ?? null;
    },

    addFromDidi: (chatId, { id, ...entry }, at) =>
      inTransaction(chatId, async (client) => {
        const known = await client.query("select from factory.chats where id = $1", [
          chatId,
        ]);
        if (known.rowCount === 0) return "unknown";
        return (await addEvent(client, chatId, id, entry, at)) ? "added" : "repeated";
      }),

    addTurn: (chatId, { entries, plan, thread, call }, at) =>
      inTransaction(chatId, async (client) => {
        for (const entry of entries)
          await addEvent(client, chatId, randomUUID(), entry, at);
        if (plan !== undefined)
          await client.query(
            `insert into factory.chat_plans (chat_id, version, content, hash, at)
             values ($1, $2, $3, $4, $5)`,
            [
              chatId,
              plan.version,
              JSON.stringify(plan.content),
              chatPlanHash(plan.content),
              at,
            ],
          );
        if (thread !== undefined) {
          await client.query(
            `insert into factory.chats (id, project_id, title, created_at)
             values ($1, $2, $3, $4)`,
            [thread.id, thread.projectId, storableText(thread.title), at],
          );
          const opening: ChatEntry = { kind: "didi", text: thread.opening };
          await addEvent(client, thread.id, randomUUID(), opening, at);
        }
        if (call !== null)
          await client.query(
            `insert into factory.chat_calls
               (id, chat_id, persona, provider, model, tier, requests, tokens, cost_usd, at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              randomUUID(),
              chatId,
              call.persona,
              call.route.provider,
              call.route.model,
              call.route.tier,
              call.requests,
              JSON.stringify(call.tokens),
              call.costUsd,
              at,
            ],
          );
      }),

    async readRoutingSettings() {
      const { rows } = await pool.query<{ key: string; value: Json }>(
        "select key, value from factory.settings where key = any($1)",
        [Object.values(ROUTING_SETTINGS)],
      );
      const valueOf = (key: string): Json =>
        rows.find((row) => row.key === key)?.value ?? null;
      return {
        policy: valueOf(ROUTING_SETTINGS.policy),
        catalog: valueOf(ROUTING_SETTINGS.catalog),
        providers: valueOf(ROUTING_SETTINGS.providers),
        outputNeeds: valueOf(ROUTING_SETTINGS.outputNeeds),
      };
    },
  };
}

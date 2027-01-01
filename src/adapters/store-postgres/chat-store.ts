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
import { pickMessage, type DrawingPick } from "../../core/drawings.ts";
import type { PersonaId } from "../../core/personas.ts";
import {
  firstThreadEntry,
  tryOf,
  type ProjectProposal,
} from "../../core/project-proposals.ts";
import { SUBMITTABLE_STATES } from "../../core/plans.ts";
import {
  PROJECT_RECORD_LIMITS,
  type ProjectRecords,
} from "../../core/project-records.ts";
import {
  ROUTING_SETTINGS,
  type Route,
  type RoutingSettingValues,
} from "../../core/routing.ts";
import type { RunTokens } from "../../core/runs.ts";
import { storableJson, storableText } from "../../core/storable-text.ts";
import type { Json } from "../../core/store.ts";
import type { ThreadBuilds } from "../../core/thread-builds.ts";
import { readFollowedTaps, readProjectTaps, type FollowedTap } from "./project-taps.ts";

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

/** `stale`: the plan is no longer the one Didi saw. */
export type BuildTap = "added" | "repeated" | "stale" | "unknown";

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
  /**
   * Keeps Didi's pick on a drawing as a message of Didi's (ADR 0142). `stale`: a newer drawing took
   * its place, or the plan is being built.
   */
  addPick(chatId: string, id: string, pick: DrawingPick, at: Date): Promise<BuildTap>;
  /** The page of the drawing in a message, as its model wrote it. */
  readDrawingPage(messageId: string): Promise<string | null>;
  /** Adds what a turn wrote. A plan written while Didi tapped "Build it" is left out. */
  addTurn(chatId: string, turn: ChatTurn, at: Date): Promise<void>;
  /** Keeps Didi's tap on "Build it", when it names the newest plan and that plan is ready. */
  addBuild(
    chatId: string,
    tap: { planVersion: number; hash: string },
    at: Date,
  ): Promise<BuildTap>;
  /** Keeps Didi's "Start it anyway". `unknown` when Didi has not tapped "Build it" there. */
  addEarlyStart(chatId: string, at: Date): Promise<"added" | "repeated" | "unknown">;
  /**
   * Keeps Didi's tap on "Create project" (ADR 0139). `stale`: a newer card took the place of the
   * one Didi tapped, or its name is taken.
   */
  addProjectTap(messageId: string, at: Date): Promise<BuildTap>;
  /** The new projects that still have to be seen through. */
  readFollowedTaps(): Promise<FollowedTap[]>;
  /** Opens the first plan's thread of a recorded project, once. It has the message's id. */
  openFirstThread(messageId: string, at: Date): Promise<void>;
  readRoutingSettings(): Promise<RoutingSettingValues>;
  /** What a thread reads of its project (D-602). */
  readProjectRecords(projectId: string): Promise<ProjectRecords>;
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
    // A drawing's page is long, and only its frame needs it.
    `select chat_id as "chatId", id, seq::float8 as seq, at, kind,
            body #- '{card,page}' as body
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
  const { rows: builds } = await client.query<{
    chatId: string;
    planVersion: number;
    hash: string;
    startedAnyway: boolean;
  }>(
    `select b.chat_id as "chatId", b.plan_version as "planVersion", b.hash,
            s.chat_id is not null as "startedAnyway"
     from factory.chat_builds b left join factory.chat_early_starts s on s.chat_id = b.chat_id
     where b.chat_id = any($1)`,
    [ids],
  );
  const projectTaps = ids.includes(MAIN_CHAT) ? await readProjectTaps(client) : [];
  const buildOf = new Map(builds.map(({ chatId, ...build }) => [chatId, build]));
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
      build: buildOf.get(chat.id) ?? null,
      projectTaps: chat.id === MAIN_CHAT ? projectTaps : [],
    };
  });
}

/** Adds a thread, which starts with Didi's own words. */
async function addThread(
  client: Query,
  thread: NonNullable<ChatTurn["thread"]>,
  at: Date,
): Promise<void> {
  await client.query(
    `insert into factory.chats (id, project_id, title, created_at)
     values ($1, $2, $3, $4)`,
    [thread.id, thread.projectId, storableText(thread.title), at],
  );
  const opening: ChatEntry = { kind: "didi", text: thread.opening };
  await addEvent(client, thread.id, randomUUID(), opening, at);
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

    addPick: (chatId, id, pick, at) =>
      inTransaction(chatId, async (client) => {
        const chat = (await readChats(client, chatId))[0];
        if (chat === undefined) return "unknown";
        if (chat.events.some((event) => event.id === id)) return "repeated";
        const message = pickMessage(chat.events, pick);
        if (typeof message === "string") return message;
        if (chat.build !== null) return "stale";
        await addEvent(client, chatId, id, { kind: "didi", ...message, pick }, at);
        return "added";
      }),

    async readDrawingPage(messageId) {
      const { rows } = await pool.query<{ page: string }>(
        `select body->'card'->>'page' as page from factory.chat_messages
         where id = $1 and kind = 'persona' and body->'card'->>'kind' = 'drawing'`,
        [messageId],
      );
      return rows[0]?.page ?? null;
    },

    addTurn: (chatId, { entries, plan, thread, call }, at) =>
      inTransaction(chatId, async (client) => {
        for (const entry of entries)
          await addEvent(client, chatId, randomUUID(), entry, at);
        if (plan !== undefined)
          await client.query(
            `insert into factory.chat_plans (chat_id, version, content, hash, at)
             select $1, $2, $3, $4, $5
             where not exists (select from factory.chat_builds where chat_id = $1)`,
            [
              chatId,
              plan.version,
              JSON.stringify(plan.content),
              chatPlanHash(plan.content),
              at,
            ],
          );
        if (thread !== undefined) await addThread(client, thread, at);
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

    addBuild: (chatId, { planVersion, hash }, at) =>
      inTransaction(chatId, async (client) => {
        const chat = (await readChats(client, chatId))[0];
        if (chat === undefined) return "unknown";
        const { build } = chat;
        if (build !== null) return build.hash === hash ? "repeated" : "stale";
        if (
          !chat.plan.ready ||
          chat.planVersion !== planVersion ||
          chatPlanHash(chat.plan) !== hash
        )
          return "stale";
        await client.query(
          `insert into factory.chat_builds (chat_id, plan_version, hash, at)
           values ($1, $2, $3, $4)`,
          [chatId, planVersion, hash, at],
        );
        return "added";
      }),

    addEarlyStart: (chatId, at) =>
      inTransaction(chatId, async (client) => {
        const build = await client.query(
          "select from factory.chat_builds where chat_id = $1",
          [chatId],
        );
        if (build.rowCount === 0) return "unknown";
        const { rowCount } = await client.query(
          `insert into factory.chat_early_starts (chat_id, at) values ($1, $2)
           on conflict (chat_id) do nothing`,
          [chatId, at],
        );
        return rowCount === 1 ? "added" : "repeated";
      }),

    addProjectTap: (messageId, at) =>
      inTransaction(MAIN_CHAT, async (client) => {
        const main = (await readChats(client, MAIN_CHAT))[0]!;
        const next = tryOf(main.events, main.projectTaps, messageId);
        if (typeof next === "string") return next;
        await client.query(
          "insert into factory.project_taps (message_id, try, at) values ($1, $2, $3)",
          [messageId, next, at],
        );
        return "added";
      }),

    readFollowedTaps: () => readFollowedTaps(pool),

    openFirstThread: (messageId, at) =>
      inTransaction(MAIN_CHAT, async (client) => {
        const known = await client.query("select from factory.chats where id = $1", [
          messageId,
        ]);
        if (known.rowCount !== 0) return;
        const { rows } = await client.query<{
          idea: ProjectProposal["idea"];
          projectId: string;
          seen: number;
        }>(
          `select m.body->'card'->'proposal'->'idea' as idea, p.id as "projectId",
                  -- What the newest turn had read, so a message Didi just sent is still answered.
                  (select (t.body->>'seen')::float8 from factory.chat_messages t
                   where t.chat_id = m.chat_id and t.kind in ('persona', 'asked')
                   order by t.seq desc limit 1) as seen
           from factory.chat_messages m
           join factory.projects p on p.slug = m.body->'card'->'proposal'->>'slug'
           where m.id = $1`,
          [messageId],
        );
        const [found] = rows;
        if (found === undefined) throw new Error("the new project is not recorded");
        const { idea, projectId, seen } = found;
        await addEvent(
          client,
          MAIN_CHAT,
          randomUUID(),
          firstThreadEntry(messageId, seen),
          at,
        );
        await addThread(client, { id: messageId, projectId, ...idea }, at);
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

    async readProjectRecords(projectId) {
      const summaries = await pool.query<NonNullable<ProjectRecords["summary"]>>(
        `select commit_sha as "commitSha", summary as text, at
         from factory.project_summaries where project_id = $1`,
        [projectId],
      );
      const accepted = await pool.query<ProjectRecords["accepted"][number]>(
        `select title, plan, product_direction as "productDirection",
                accepted_by as "acceptedBy", at
         from factory.app_accepted_plans where project_id = $1
         order by at desc, id limit $2`,
        [projectId, PROJECT_RECORD_LIMITS.accepted],
      );
      const returned = await pool.query<ProjectRecords["returned"][number]>(
        `select title, words, at from factory.app_returned_plans
         where project_id = $1 order by at desc, id limit $2`,
        [projectId, PROJECT_RECORD_LIMITS.returned],
      );
      return {
        summary: summaries.rows[0] ?? null,
        accepted: accepted.rows,
        returned: returned.rows,
      };
    },
  };
}

/** The runner's side of "Build it" (ADR 0129), for a connection in the factory_runner role. */
export function createThreadBuilds(pool: pg.Pool): ThreadBuilds {
  return {
    async waiting() {
      const { rows } = await pool.query<{ id: string }>(
        `select b.chat_id as id from factory.chat_builds b
         left join factory.nodes n on n.id::text = b.chat_id
         where n.id is null or n.state = any($1) order by b.at, b.chat_id`,
        [SUBMITTABLE_STATES],
      );
      const threads: ChatRecord[] = [];
      for (const { id } of rows) threads.push(...(await readChats(pool, id)));
      return threads;
    },
  };
}

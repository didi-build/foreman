// Seam: the app's chats against Postgres (ADR 0128, migration 0049), connected as the factory_app
// role. Rows can be added and never changed. Made-up data only.
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createAppStore } from "../../src/adapters/store-postgres/app-store.ts";
import {
  createChatStore,
  type ChatCall,
  type ChatStore,
} from "../../src/adapters/store-postgres/chat-store.ts";
import {
  applyMigrations,
  readMigrations,
} from "../../src/adapters/store-postgres/migrate.ts";
import { asked, said } from "../../src/core/chat-testing.ts";
import { chatPlanHash, MAIN_CHAT, NO_PLAN } from "../../src/core/chat.ts";
import { adminUrl, createTestDatabase, dropTestDatabase } from "./database.ts";

const DB = `foreman_chat_test_${process.pid}`;
const AT = new Date("2026-12-22T12:00:00Z");
const PROJECT = randomUUID();
const CALL: ChatCall = {
  persona: "product",
  route: { provider: "test", model: "maker/model-1", tier: "standard" },
  requests: 1,
  tokens: { uncachedInput: 10, cachedInput: 5, output: 3 },
  costUsd: 0.02,
};

describe.skipIf(!adminUrl)(
  "the app's chats on Postgres as factory_app (database integration, ADR 0128)",
  () => {
    let owner: pg.Pool;
    let app: pg.Pool;
    let store: ChatStore;
    let thread: string;

    beforeAll(async () => {
      const url = createTestDatabase(DB);
      owner = new pg.Pool({ connectionString: url, max: 1 });
      await applyMigrations(owner, readMigrations());
      await owner.query(
        `insert into factory.projects (id, slug, name, repo, created_at)
         values ($1, 'notes', 'Notes', 'example/notes', $2)`,
        [PROJECT, AT],
      );
      app = new pg.Pool({
        connectionString: url,
        max: 3,
        options: "-c role=factory_app",
      });
      store = createChatStore(app);
    });

    /** Each test has a thread of its own, opened from the main chat. */
    beforeEach(async () => {
      thread = randomUUID();
      await store.addTurn(
        MAIN_CHAT,
        {
          entries: [{ ...said("product", 1), card: { kind: "work", workId: thread } }],
          thread: {
            id: thread,
            projectId: PROJECT,
            title: "Search",
            opening: "An idea",
          },
          call: null,
        },
        AT,
      );
    });

    afterAll(async () => {
      await Promise.all([owner?.end(), app?.end()]);
      dropTestDatabase(DB);
    });

    it("has the main chat from the start, and a new thread opens with Didi's words", async () => {
      expect((await store.listChatIds())[0]).toBe(MAIN_CHAT);
      expect(await store.readChat(MAIN_CHAT)).toMatchObject({
        projectId: null,
        plan: NO_PLAN,
        planVersion: 0,
      });
      expect(await store.readChat(thread)).toMatchObject({
        id: thread,
        projectId: PROJECT,
        title: "Search",
        events: [{ kind: "didi", text: "An idea", at: AT }],
        costUsd: 0,
      });
      expect(await store.readChat(randomUUID())).toBeNull();
    });

    it("stores a message once however often it is sent", async () => {
      const message = { kind: "didi", id: randomUUID(), text: "Hello" } as const;
      expect(await store.addFromDidi(thread, message, AT)).toBe("added");
      expect(await store.addFromDidi(thread, message, AT)).toBe("repeated");
      expect((await store.readChat(thread))?.events).toHaveLength(2);
      expect(
        await store.addFromDidi(randomUUID(), { ...message, id: randomUUID() }, AT),
      ).toBe("unknown");
    });

    it("keeps a turn's messages in order, with its plan and its cost", async () => {
      const plan = {
        settled: [{ persona: "product" as const, text: "One box" }],
        draft: null,
        ready: false,
      };
      const entries = [said("product", 1), asked("developer", "product", 1)];
      await store.addTurn(
        thread,
        { entries, plan: { version: 1, content: plan }, call: CALL },
        AT,
      );
      const next = { ...plan, settled: [] };
      await store.addTurn(
        thread,
        {
          entries: [said("developer", 3)],
          plan: { version: 2, content: next },
          call: { ...CALL, persona: "developer" },
        },
        AT,
      );
      const chat = await store.readChat(thread);
      expect(chat?.events.slice(1)).toMatchObject([
        ...entries,
        { kind: "persona", persona: "developer" },
      ]);
      const order = chat?.events.map(({ seq }) => seq) ?? [];
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(chat).toMatchObject({ plan: next, planVersion: 2, costUsd: 0.04 });
      const { rows } = await app.query(
        "select hash from factory.chat_plans where chat_id = $1 order by version",
        [thread],
      );
      expect(rows).toEqual([
        { hash: chatPlanHash(plan) },
        { hash: chatPlanHash(next) },
      ]);
    });

    it("stores nothing of a turn when one part of it cannot be stored", async () => {
      const turn = {
        entries: [said("product", 1)],
        plan: { version: 1, content: NO_PLAN },
        call: CALL,
      };
      await store.addTurn(thread, turn, AT);
      await expect(store.addTurn(thread, turn, AT)).rejects.toThrow();
      expect(await store.readChat(thread)).toMatchObject({ costUsd: 0.02 });
      expect((await store.readChat(thread))?.events).toHaveLength(2);
    });

    it("lets one conversation be written while another is held", async () => {
      const holder = await app.connect();
      try {
        await holder.query("begin");
        await holder.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
          `chat ${MAIN_CHAT}`,
        ]);
        const message = { kind: "didi", id: randomUUID(), text: "Hello" } as const;
        expect(await store.addFromDidi(thread, message, AT)).toBe("added");
        let isStored = false;
        const held = store
          .addFromDidi(MAIN_CHAT, { ...message, id: randomUUID() }, AT)
          .then(() => (isStored = true));
        await store.readChat(MAIN_CHAT);
        expect(isStored).toBe(false);
        await holder.query("commit");
        await held;
      } finally {
        holder.release();
      }
    });

    it("counts in the app's costs, the main chat's under no project", async () => {
      await store.addTurn(MAIN_CHAT, { entries: [], call: CALL }, AT);
      const { insights, chats } = await createAppStore(app).readRecords(AT);
      const day = "2026-12-22";
      expect(insights.costs).toContainEqual({
        day,
        projectId: null,
        bot: "product",
        usd: 0.02,
      });
      expect(insights.costs).toContainEqual({
        day,
        projectId: PROJECT,
        bot: "developer",
        usd: 0.02,
      });
      expect(chats[0]?.id).toBe(MAIN_CHAT);
    });

    it("reads how to pick the chat's model", async () => {
      const settings = await store.readRoutingSettings();
      expect(Object.values(settings).every((value) => value !== null)).toBe(true);
    });

    it.each([
      ["change a message", "update factory.chat_messages set body = '{}'"],
      ["change a plan", "update factory.chat_plans set content = '{}'"],
      ["rename a thread", "update factory.chats set title = 'x'"],
      ["remove a message", "delete from factory.chat_messages"],
      ["forget a cost", "delete from factory.chat_calls"],
    ])("may not %s", async (_what, sql) => {
      await expect(app.query(sql)).rejects.toThrow(/permission denied/);
      await expect(owner.query(sql)).rejects.toThrow();
    });
  },
);

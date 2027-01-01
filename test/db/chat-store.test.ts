// Seam: the app's chats against Postgres (ADR 0128, migration 0049), connected as the factory_app
// role. Rows can be added and never changed. Made-up data only.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createAppStore } from "../../src/adapters/store-postgres/app-store.ts";
import {
  createChatStore,
  createThreadBuilds,
  type ChatCall,
  type ChatStore,
} from "../../src/adapters/store-postgres/chat-store.ts";
import {
  applyMigrations,
  readMigrations,
} from "../../src/adapters/store-postgres/migrate.ts";
import { isDrawing, pageProblem, type Drawing } from "../../src/core/drawings.ts";
import { asked, said } from "../../src/core/chat-testing.ts";
import { createProjectTaps } from "../../src/adapters/store-postgres/project-taps.ts";
import { createProjectSummaries } from "../../src/adapters/store-postgres/project-summaries.ts";
import {
  chatPlanHash,
  MAIN_CHAT,
  NO_PLAN,
  type ChatPlan,
} from "../../src/core/chat.ts";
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

    it("opens one thread with the first drawing, where there is a foreman-app (migration 0072)", async () => {
      const migration = readFileSync("db/migrations/0072_first_drawing.sql", "utf8");
      const threads = async () =>
        (await store.listChatIds()).filter((id) => id !== MAIN_CHAT && id !== thread);
      const before = await threads();
      await owner.query(migration);
      expect(await threads()).toEqual(before);
      await owner.query(
        `insert into factory.projects (id, slug, name, repo, created_at)
         values ($1, 'foreman-app', 'Foreman App', 'example/foreman-app', $2)`,
        [randomUUID(), AT],
      );
      await owner.query(migration);
      await owner.query(migration);
      const added = (await threads()).filter((id) => !before.includes(id));
      expect(added).toHaveLength(1);
      const events = (await store.readChat(added[0]!))?.events ?? [];
      expect(events).toHaveLength(1);
      expect(events.filter(isDrawing)[0]?.card.drawing.parts).toHaveLength(3);
      const page = (await store.readDrawingPage(events[0]!.id)) ?? "";
      expect(page).toContain("Form trial needs a fix.");
      expect(pageProblem(page)).toBeNull();
      const choices = [2, 1, 0];
      const pick = { messageId: events[0]!.id, choices };
      expect(await store.addPick(added[0]!, randomUUID(), pick, AT)).toBe("added");
    });

    it("keeps a drawing's page out of the conversation, and a pick beside its words", async () => {
      const drawing: Drawing = {
        title: "Health",
        height: 260,
        parts: [{ name: "Loudest", choices: ["Sentence", "Tile"], first: 0 }],
      };
      const messageId = randomUUID();
      const body = {
        persona: "designer",
        text: "Shape it.",
        seen: 1,
        card: { kind: "drawing", drawing, page: "<p>The picture</p>" },
      };
      await owner.query(
        `insert into factory.chat_messages (id, chat_id, kind, body, at)
         values ($1, $2, 'persona', $3, $4)`,
        [messageId, thread, JSON.stringify(body), AT],
      );
      expect((await store.readChat(thread))?.events.at(-1)).toMatchObject({
        card: { kind: "drawing", drawing },
      });
      expect(JSON.stringify(await store.readChat(thread))).not.toContain("picture");
      expect(await store.readDrawingPage(messageId)).toBe("<p>The picture</p>");
      expect(await store.readDrawingPage(randomUUID())).toBeNull();

      const pick = { messageId, choices: [1] };
      const id = randomUUID();
      expect(await store.addPick(thread, id, pick, AT)).toBe("added");
      expect(await store.addPick(thread, id, pick, AT)).toBe("repeated");
      expect((await store.readChat(thread))?.events.at(-1)).toMatchObject({
        kind: "didi",
        text: "My pick for “Health”:\nLoudest: Tile",
        pick,
      });
      expect(
        await store.addPick(thread, randomUUID(), { ...pick, choices: [5] }, AT),
      ).toBe("unknown");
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

    describe("Build it (migration 0051, ADR 0129)", () => {
      const draft = {
        title: "Search",
        plan: "A box.",
        productDirection: "Fast.",
        changesUi: false,
      };
      const READY = { settled: [], draft, ready: true };
      const tap = { planVersion: 1, hash: chatPlanHash(READY) };
      const planned = (content: ChatPlan = READY, version = 1) =>
        store.addTurn(
          thread,
          { entries: [], plan: { version, content }, call: null },
          AT,
        );

      it("keeps one tap, on the newest plan only", async () => {
        expect(await store.addBuild(randomUUID(), tap, AT)).toBe("unknown");
        await planned({ ...READY, ready: false });
        expect(await store.addBuild(thread, tap, AT)).toBe("stale");
        await planned(READY, 2);
        expect(await store.addBuild(thread, tap, AT)).toBe("stale");
        const now = { ...tap, planVersion: 2 };
        expect(await store.addBuild(thread, now, AT)).toBe("added");
        expect(await store.addBuild(thread, now, AT)).toBe("repeated");
        expect((await store.readChat(thread))?.build).toEqual({
          ...now,
          startedAnyway: false,
        });
      });

      it("keeps one early start, for a plan Didi approved (migration 0060, ADR 0135)", async () => {
        await planned();
        expect(await store.addEarlyStart(thread, AT)).toBe("unknown");
        await store.addBuild(thread, tap, AT);
        expect(await store.addEarlyStart(thread, AT)).toBe("added");
        expect(await store.addEarlyStart(thread, AT)).toBe("repeated");
        expect((await store.readChat(thread))?.build?.startedAnyway).toBe(true);
      });

      it("reads what a plan waits for even when that ended long ago", async () => {
        const ended = randomUUID();
        await owner.query(
          `insert into factory.nodes (id, project_id, type, state, owner_role, title,
             state_since, created_at, updated_at)
           values ($1, $2, 'idea', 'rejected', 'runner', 'Before', $3, $3, $3)`,
          [ended, PROJECT, AT],
        );
        await planned({ ...READY, draft: { ...READY.draft, waitsOn: [ended] } });
        const { nodes } = await createAppStore(app).readRecords(AT);
        expect(nodes.map(({ id }) => id)).toContain(ended);
      });

      it("leaves out a plan that a persona was still writing", async () => {
        await planned();
        await store.addBuild(thread, tap, AT);
        await planned({ ...READY, ready: false }, 2);
        expect(await store.readChat(thread)).toMatchObject({
          plan: READY,
          planVersion: 1,
        });
      });

      it("waits for the runner until its idea is past planning, and is one piece of work with it", async () => {
        await planned();
        await store.addBuild(thread, tap, AT);
        const runner = new pg.Pool({
          connectionString: owner.options.connectionString,
          max: 1,
          options: "-c role=factory_runner",
        });
        try {
          const waiting = async () =>
            (await createThreadBuilds(runner).waiting()).filter(
              ({ id }) => id === thread,
            );
          expect(await waiting()).toMatchObject([{ projectId: PROJECT, build: tap }]);
          await owner.query(
            `insert into factory.nodes (id, project_id, type, state, owner_role, title,
               state_since, created_at, updated_at)
             values ($1, $2, 'idea', 'submitted', 'runner', 'Search', $3, $3, $3)`,
            [thread, PROJECT, AT],
          );
          expect(await waiting()).toHaveLength(1);
          await owner.query("update factory.nodes set state = 'parked' where id = $1", [
            thread,
          ]);
          expect(await waiting()).toEqual([]);
          // A thread's own idea is read even when it is over, so the app can leave both out.
          const { nodes } = await createAppStore(app).readRecords(AT);
          expect(nodes.map(({ id }) => id)).toContain(thread);
        } finally {
          await runner.end();
        }
      });
    });

    describe("Create project (migration 0066, ADR 0139)", () => {
      const proposal = {
        slug: "garden-notes",
        displayName: "Garden Notes",
        purpose: "Notes.",
        collectsPersonalData: true,
        objectStorage: false,
        idea: { title: "Share notes", opening: "An app for my garden club" },
      };
      const propose = async (): Promise<string> => {
        await store.addTurn(
          MAIN_CHAT,
          {
            entries: [
              { ...said("product", 7), card: { kind: "newProject", proposal } },
            ],
            call: null,
          },
          AT,
        );
        return (await store.readChat(MAIN_CHAT))!.events.at(-1)!.id;
      };

      it("goes from one tap to a thread, with each role writing only its own part", async () => {
        const id = await propose();
        expect(await store.addProjectTap(randomUUID(), AT)).toBe("unknown");
        expect(await store.addProjectTap(id, AT)).toBe("added");
        expect(await store.addProjectTap(id, AT)).toBe("repeated");
        const runner = new pg.Pool({
          connectionString: owner.options.connectionString,
          max: 2,
          options: "-c role=factory_runner",
        });
        try {
          const taps = createProjectTaps(runner);
          const [waiting] = await taps.unfinished();
          expect(waiting).toEqual({
            tap: { messageId: id, tries: 1, events: [] },
            proposal,
          });
          const { tap } = waiting!;
          // Two flows at once: one of them gets it, and again only after the time is over.
          const begun = [taps.begin(tap, AT, 60_000), taps.begin(tap, AT, 60_000)];
          expect((await Promise.all(begun)).sort()).toEqual([false, true]);
          const later = new Date(AT.getTime() + 60_000);
          expect(await taps.begin(tap, later, 60_000)).toBe(true);

          await expect(store.openFirstThread(id, AT)).rejects.toThrow("not recorded");
          await owner.query(
            `insert into factory.projects (id, slug, name, repo, deploy_target, created_at)
             values ($1, 'garden-notes', 'Garden Notes', 'example/garden', 'cloudflare', $2)`,
            [randomUUID(), AT],
          );
          await taps.add(tap, { kind: "recorded" }, AT);
          expect(await store.readFollowedTaps()).toMatchObject([
            { tap: { messageId: id }, hasThread: false },
          ]);
          await store.openFirstThread(id, AT);
          await store.openFirstThread(id, AT);
          expect(await store.readFollowedTaps()).toMatchObject([{ hasThread: true }]);
          expect(await store.readChat(id)).toMatchObject({
            title: "Share notes",
            events: [{ kind: "didi", text: "An app for my garden club" }],
          });
          const main = (await store.readChat(MAIN_CHAT))!;
          expect(main.events.at(-1)).toMatchObject({
            card: { kind: "work", workId: id },
            seen: 7,
          });

          await taps.add(tap, { kind: "stopped", reason: "too_slow" }, AT);
          expect(await taps.begin(tap, new Date(AT.getTime() + 900_000), 1)).toBe(
            false,
          );
          expect(await store.addProjectTap(id, AT)).toBe("added");
          expect(await taps.unfinished()).toMatchObject([{ tap: { tries: 2 } }]);
          await taps.add({ ...tap, tries: 2 }, { kind: "site" }, AT);
          expect(await taps.unfinished()).toEqual([]);
          expect(await store.readFollowedTaps()).toEqual([]);

          await expect(
            runner.query("insert into factory.project_taps values ($1, 9, now())", [
              id,
            ]),
          ).rejects.toThrow(/permission denied/);
          await expect(
            app.query(
              "insert into factory.project_tap_events (message_id, try, kind, at) values ($1, 1, 'site', now())",
              [id],
            ),
          ).rejects.toThrow(/permission denied/);
        } finally {
          await runner.end();
        }
      });
    });

    describe("what a thread reads of its project (migration 0053, D-602)", () => {
      const other = randomUUID();
      const idea = randomUUID();
      const decide = async (over: Record<string, unknown>) => {
        const row = {
          id: randomUUID(),
          project_id: PROJECT,
          node_id: idea,
          kind: "council_decision",
          scope: {},
          text_verbatim: "",
          by_actor: "runner",
          recorded_at: AT,
          ...over,
        };
        await owner.query(
          `insert into factory.decisions (${Object.keys(row).join(", ")})
           values (${Object.keys(row)
             .map((_, index) => `$${index + 1}`)
             .join(", ")})`,
          Object.values(row),
        );
        return row.id;
      };
      const accepted = { kind: "plan_accepted", recordedBy: "runner" };

      it("gets the accepted plans, the returned ones and the summary, and nothing else", async () => {
        await owner.query(
          "insert into factory.projects (id, slug, name, repo, deploy_target, created_at) values ($1, 'other-one', 'Other', 'example/other', 'cloudflare', $2)",
          [other, AT],
        );
        await owner.query(
          `insert into factory.nodes (id, project_id, type, state, owner_role, title,
             state_since, created_at, updated_at)
           values ($1, $2, 'idea', 'triage', 'triage', 'Tags', $3, $3, $3)`,
          [idea, PROJECT, AT],
        );
        const submission = randomUUID();
        await owner.query(
          `insert into factory.evidence (id, node_id, kind, ref, payload, recorded_by, recorded_at)
           values ($1, $2, 'agent_report', 'plan', $3, 'planning', $4)`,
          [submission, idea, { productDirection: "Simple.", secret: "no" }, AT],
        );
        await decide({
          scope: { ...accepted, submissionId: submission },
          text_verbatim: "Labels.",
        });
        await decide({ text_verbatim: "a private decision" });
        const reversed = await decide({ scope: accepted, text_verbatim: "undone" });
        await owner.query(
          "insert into factory.decision_events (id, decision_id, kind, recorded_by, recorded_at) values ($1, $2, 'reversed', 'didi', $3)",
          [randomUUID(), reversed, AT],
        );
        for (const topic of [`plan-approval:${idea}`, "another-topic"]) {
          const answer = await decide({
            kind: "answer",
            by_actor: "didi",
            text_verbatim: `words on ${topic === "another-topic" ? "something else" : "the plan"}`,
          });
          await owner.query(
            `insert into factory.gate_requests (id, project_id, node_id, topic_key, kind, owner,
               blocking, status, payload, decision_id, created_at, answered_at)
             values ($1, $2, $3, $4, 'scope', 'didi', true, 'answered', '{}', $5, $6, $6)`,
            [randomUUID(), PROJECT, idea, topic, answer, AT],
          );
        }
        const runner = new pg.Pool({
          connectionString: owner.options.connectionString,
          max: 1,
          options: "-c role=factory_runner",
        });
        const summaries = createProjectSummaries(runner);
        const summary = { commitSha: "a".repeat(40), text: "old", at: AT };
        try {
          await summaries.save(PROJECT, summary);
          await summaries.save(PROJECT, { ...summary, text: "- src/ (3 files)" });
        } finally {
          await runner.end();
        }

        expect(await store.readProjectRecords(PROJECT)).toEqual({
          summary: { ...summary, text: "- src/ (3 files)" },
          accepted: [
            {
              title: "Tags",
              plan: "Labels.",
              productDirection: "Simple.",
              acceptedBy: "didi",
              at: AT,
            },
          ],
          returned: [{ title: "Tags", words: "words on the plan", at: AT }],
        });
        for (const sql of [
          "update factory.project_summaries set summary = 'x'",
          "select id from factory.decisions",
          "select id from factory.evidence",
        ])
          await expect(app.query(sql)).rejects.toThrow(/permission denied/);
        expect(await store.readProjectRecords(other)).toEqual({
          summary: null,
          accepted: [],
          returned: [],
        });
      });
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
      ["take back a tap on Build it", "delete from factory.chat_builds"],
      ["take back an early start", "delete from factory.chat_early_starts"],
      ["take back a new project", "delete from factory.project_taps"],
      ["change how far one is", "delete from factory.project_tap_events"],
      ["forget a cost", "delete from factory.chat_calls"],
    ])("may not %s", async (_what, sql) => {
      await expect(app.query(sql)).rejects.toThrow(/permission denied/);
      await expect(owner.query(sql)).rejects.toThrow();
    });
  },
);

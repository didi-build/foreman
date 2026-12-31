// Seam: the app service's reads and sessions against Postgres (ADR 0126, migration 0046),
// connected as the factory_app role. Its grants and row level security back up "reads only": it
// changes nothing in Foreman's records and cannot read an approval link, a run token, a decision
// or evidence. The rows are made by the migration's owner. Made-up data only.
import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import {
  createAppAnswers,
  createAppStore,
  type AppStore,
} from "../../src/adapters/store-postgres/app-store.ts";
import {
  applyMigrations,
  readMigrations,
} from "../../src/adapters/store-postgres/migrate.ts";
import { createPostgresStore } from "../../src/adapters/store-postgres/store.ts";
import type { ClosureChange } from "../../src/core/closures.ts";
import type { AppAnswer } from "../../src/core/app-answers.ts";
import type { AppModelInUse } from "../../src/core/app-team.ts";
import { APP_SETTING_KEYS, appWorkspace } from "../../src/core/app-workspace.ts";
import { ANSWER_PROBLEMS } from "../../src/core/approvals.ts";
import { EVAL_TASK_TYPES } from "../../src/core/model-eval.ts";
import {
  chooseRoute,
  ROUTING_SETTINGS,
  type RoutingPolicy,
} from "../../src/core/routing.ts";
import { MIGRATED_MODEL_EVAL } from "../../src/core/routing-testing.ts";
import type { Json } from "../../src/core/store.ts";
import { adminUrl, createTestDatabase, dropTestDatabase } from "./database.ts";

const DB = `foreman_app_test_${process.pid}`;
const AT = new Date("2026-12-20T12:00:00Z");
const HASH = "a".repeat(64);

const NAMES = [
  "project",
  "idea",
  "rejected",
  "design",
  "code",
  "cancelled",
  "rework",
  "loose",
  "ask",
  "answered",
  "councils",
] as const;
type Name = (typeof NAMES)[number];
const ids = Object.fromEntries(NAMES.map((name) => [name, randomUUID()])) as Record<
  Name,
  string
>;

describe.skipIf(!adminUrl)(
  "the app's store on Postgres as factory_app (database integration, ADR 0126)",
  () => {
    let databaseUrl: string;
    let owner: pg.Pool;
    let app: pg.Pool;
    let store: AppStore;

    async function insert(table: string, row: Record<string, unknown>) {
      const names = Object.keys(row);
      await owner.query(
        `insert into factory.${table} (${names.join(", ")})
         values (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
        Object.values(row),
      );
    }
    const node = (name: Name, type: string, track: string | null, state: string) =>
      insert("nodes", {
        id: ids[name],
        project_id: ids.project,
        type,
        track,
        state,
        owner_role: "runner",
        title: `The ${name}`,
        body: { secretNote: "not for the app" },
        state_since: AT,
        created_at: AT,
        updated_at: AT,
      });
    const edge = (from: Name, to: Name, type: string) =>
      insert("edges", {
        id: randomUUID(),
        from_node: ids[from],
        to_node: ids[to],
        type,
        created_at: AT,
      });
    const gate = (name: Name, over: Record<string, unknown>) =>
      insert("gate_requests", {
        id: ids[name],
        project_id: ids.project,
        node_id: ids.design,
        topic_key: `topic:${name}`,
        kind: "visual_approval",
        owner: "didi",
        blocking: true,
        payload: { question: `The question of ${name}` },
        approval_url: "https://windmill.example.com/approve/secret",
        status: "open",
        created_at: AT,
        ...over,
      });
    const move = (from: string, to: string, minutes: number, mode = "applied") =>
      insert("transitions", {
        id: randomUUID(),
        node_id: ids.code,
        from_state: from,
        to_state: to,
        trigger_kind: "event",
        actor_kind: "runner",
        actor_id: "runner",
        guard_result: "[]",
        spec_version: "test",
        mode,
        at: new Date(AT.getTime() + minutes * 60_000),
      });

    const agentRun = (bot: string, startedAt: string, end: Record<string, unknown>) =>
      insert("runs", {
        id: randomUUID(),
        project_id: ids.project,
        node_id: ids.code,
        bot,
        runtime: "test",
        model: "maker/model-1",
        bot_version: "1",
        task_type: "developer:code",
        provider: "test",
        model_family: "test",
        service_tier_requested: "standard",
        routing_policy_version: "p.1",
        model_catalog_version: "c.1",
        budget: { note: "not for the app" },
        started_at: startedAt,
        ...end,
      });

    beforeAll(async () => {
      const url = createTestDatabase(DB);
      databaseUrl = url;
      owner = new pg.Pool({ connectionString: url, max: 1 });
      await applyMigrations(owner, readMigrations());
      app = new pg.Pool({
        connectionString: url,
        max: 2,
        options: "-c role=factory_app",
      });
      store = createAppStore(app);

      await insert("projects", {
        id: ids.project,
        slug: "notes",
        name: "Notes",
        repo: "example/notes",
        created_at: AT,
      });
      await insert("spec_versions", {
        version: "test",
        content_hash: "x",
        loaded_at: AT,
      });
      await node("idea", "idea", null, "handed_off");
      await node("rejected", "idea", null, "rejected");
      await node("design", "work_item", "design", "waiting_for_didi");
      await node("code", "work_item", "code", "escalated_to_didi");
      await node("cancelled", "work_item", "code", "cancelled");
      await node("rework", "work_item", "code", "ready_for_dev");
      await node("loose", "work_item", "code", "in_development");
      await edge("idea", "design", "split_into");
      await edge("idea", "code", "split_into");
      await edge("idea", "cancelled", "split_into");
      await edge("design", "code", "design_for");
      await edge("rework", "design", "reworks");
      await move("ready_for_dev", "in_development", 1);
      await move("in_development", "in_qa_review", 2);
      await move("in_qa_review", "escalated_to_council", 3);
      await move("escalated_to_council", "escalated_to_didi", 4);
      await move("verifying_on_staging", "escalated_to_council", 5, "dry_run");
      const ended = (at: string, cost: number | null) => ({
        ended_at: at,
        outcome: "success",
        cost_usd: cost,
      });
      // The day before the week starts, by a minute, and its first minute, in Toronto.
      await agentRun("qa", "2026-12-14T04:00:00Z", ended("2026-12-14T04:59:00Z", 8));
      await agentRun("qa", "2026-12-14T04:30:00Z", ended("2026-12-14T05:00:00Z", 0.5));
      await agentRun(
        "developer",
        "2026-12-20T09:00:00Z",
        ended("2026-12-20T10:00:00Z", 0.75),
      );
      await agentRun("developer", "2026-12-20T11:30:00Z", {});
      await insert("github_deliveries", {
        delivery_id: "delivery-1",
        event_type: "pull_request",
        repository: "example/notes",
        received_at: AT,
        outcome: "recorded",
      });
      await insert("scans", {
        id: randomUUID(),
        project_id: ids.project,
        commit_sha: "c".repeat(40),
        outcome: "scanned",
        summary: { words: "not for the app" },
        recorded_by: "runner:scanner",
        recorded_at: AT,
      });
      await gate("ask", {});
      await gate("councils", { owner: "council" });
      await gate("answered", { status: "cancelled" });
    });

    afterAll(async () => {
      await Promise.all([owner?.end(), app?.end()]);
      dropTestDatabase(DB);
    });

    it("reads the ideas with their items, the reworks and the items with no idea", async () => {
      const { nodes, edges } = await store.readRecords(AT);
      expect(nodes.map(({ title }) => title).sort()).toEqual([
        "The cancelled",
        "The code",
        "The design",
        "The idea",
        "The loose",
        "The rework",
      ]);
      expect(edges).toHaveLength(5);
      expect(JSON.stringify(nodes)).not.toContain("not for the app");
    });

    it("finds where an escalated item was, past the Council and past a dry run", async () => {
      const { nodes } = await store.readRecords(AT);
      expect(nodes.find(({ id }) => id === ids.code)?.escalatedFrom).toBe(
        "in_qa_review",
      );
    });

    it("reads only Didi's open requests, with their question and no link", async () => {
      const { requests } = await store.readRecords(AT);
      expect(requests).toEqual([
        {
          id: ids.ask,
          projectId: ids.project,
          nodeId: ids.design,
          kind: "visual_approval",
          topicKey: "topic:ask",
          payload: { question: "The question of ask" },
          answered: false,
          createdAt: AT,
        },
      ]);
    });

    it("keeps one answer to a request, which only the runner can take", async () => {
      const answer: AppAnswer = {
        requestId: ids.ask,
        choice: "changes_requested",
        options: [],
        words: "Bigger titles",
      };
      const problem = ANSWER_PROBLEMS.changesNeedFeedback;
      expect(await store.addAnswer({ ...answer, words: " " }, AT)).toEqual({
        kept: "refused",
        problem,
      });
      expect(await store.addAnswer(answer, AT)).toEqual({ kept: "added" });
      expect(await store.addAnswer(answer, AT)).toEqual({ kept: "repeated" });
      const other = { ...answer, words: "Smaller titles" };
      expect(await store.addAnswer(other, AT)).toEqual({ kept: "closed" });
      expect((await store.readRecords(AT)).requests).toMatchObject([
        { id: ids.ask, answered: true },
      ]);

      const runner = new pg.Pool({
        connectionString: databaseUrl,
        max: 1,
        options: "-c role=factory_runner",
      });
      try {
        expect(await createAppAnswers(runner).waiting()).toEqual([answer]);
        await expect(runner.query("delete from factory.app_answers")).rejects.toThrow(
          /permission denied/,
        );
      } finally {
        await runner.end();
      }
    });

    it("closes a plan and archives a project until they are opened again, for the runner too", async () => {
      const runner = new pg.Pool({
        connectionString: databaseUrl,
        max: 1,
        options: "-c role=factory_runner",
      });
      const plan = { workId: ids.idea, projectId: null };
      const project = { workId: null, projectId: ids.project };
      const mark = (change: Pick<ClosureChange, "workId" | "projectId" | "mark">) =>
        store.addClosure({ reason: "", ...change }, AT);
      const standing = async () => {
        const { closures } = await store.readRecords(AT);
        expect(await createPostgresStore(runner).listClosures()).toEqual(closures);
        return closures;
      };
      try {
        expect(
          await store.addClosure(
            { ...plan, mark: "wont_do", reason: "Not needed" },
            AT,
          ),
        ).toBe(true);
        // A second tap keeps the first one's words.
        expect(await mark({ ...plan, mark: "wont_do" })).toBe(true);
        expect(await mark({ ...project, mark: "archived" })).toBe(true);
        expect(await standing()).toEqual([
          { ...plan, mark: "wont_do", reason: "Not needed", at: AT },
          { ...project, mark: "archived", reason: "", at: AT },
        ]);
        await mark({ ...plan, mark: "already_done" });
        await mark({ ...project, mark: "reopened" });
        expect(await standing()).toMatchObject([{ ...plan, mark: "already_done" }]);
        await mark({ ...plan, mark: "reopened" });
        expect(await standing()).toEqual([]);
        const { rows } = await owner.query("select mark from factory.app_closures");
        expect(rows).toHaveLength(5);
        await expect(
          runner.query(
            "insert into factory.app_closures (work_id, mark, reason, at) values ('x', 'wont_do', '', now())",
          ),
        ).rejects.toThrow(/permission denied/);
      } finally {
        await runner.end();
      }
    });

    it("closes no step of a plan and nothing that does not exist", async () => {
      for (const workId of [ids.design, ids.rework, randomUUID(), "main"])
        expect(
          await store.addClosure(
            { workId, projectId: null, mark: "wont_do", reason: "" },
            AT,
          ),
        ).toBe(false);
      expect(
        await store.addClosure(
          { workId: null, projectId: randomUUID(), mark: "archived", reason: "" },
          AT,
        ),
      ).toBe(false);
    });

    it.each(["councils", "answered"] as const)(
      "keeps no answer to a request that is not open for Didi: %s",
      async (name) => {
        const answer = { requestId: ids[name], options: [], words: "Yes" };
        expect(await store.addAnswer({ ...answer, choice: "approve" }, AT)).toEqual({
          kept: "closed",
        });
      },
    );

    it.each([
      ["stop", true],
      ["cancel", false],
    ])("knows the answer %s: %s", async (choice, known) => {
      const client = await app.connect();
      try {
        await client.query("begin");
        const added = client.query(
          `insert into factory.app_answers (gate_request_id, choice, options, words, at)
           values ($1, $2, '{}', 'Not worth it', $3)`,
          [ids.councils, choice, AT],
        );
        await (known
          ? expect(added).resolves.toMatchObject({ rowCount: 1 })
          : expect(added).rejects.toThrow(/app_answers_choice_check/));
      } finally {
        await client.query("rollback");
        client.release();
      }
    });

    it("reads the app's settings and no other", async () => {
      const { settings } = await store.readRecords(AT);
      expect(Object.keys(settings).sort()).toEqual([...APP_SETTING_KEYS].sort());
      const { rows } = await app.query<{ key: string }>(
        "select key from factory.settings order by key",
      );
      // The chat also reads how to pick its model (ADR 0128).
      expect(rows.map(({ key }) => key)).toEqual(
        [...APP_SETTING_KEYS, ...Object.values(ROUTING_SETTINGS)].sort(),
      );
    });

    it("gives the app one piece of work with its steps and its request", async () => {
      const { workspace, leftOut } = appWorkspace(await store.readRecords(AT), AT);
      expect(leftOut).toEqual([]);
      const work = workspace.works.find(({ id }) => id === ids.idea);
      const titles = work?.steps.map(({ title }) => title) ?? [];
      expect([...titles].sort()).toEqual(["The code", "The design", "The rework"]);
      expect(titles.indexOf("The design")).toBeLessThan(titles.indexOf("The code"));
      expect(work?.needs.map(({ id }) => id)).toEqual([ids.ask]);
    });

    it("keeps a session until it is ended", async () => {
      await store.createSession({
        tokenHash: HASH,
        signedInWith: "google",
        passkeyId: null,
        createdAt: AT,
        lastUsedAt: AT,
        expiresAt: new Date(AT.getTime() + 1000),
      });
      const later = new Date(AT.getTime() + 500);
      await store.touchSession(HASH, later);
      expect((await store.findSession(HASH))?.lastUsedAt).toEqual(later);
      expect(await store.findSession("b".repeat(64))).toBeNull();
      await store.endSession(HASH, later);
      expect(await store.findSession(HASH)).toBeNull();
    });

    it("keeps passkeys, and removing one ends its sessions and no other", async () => {
      const passkey = (id: string, minutes: number) => ({
        id,
        publicKey: new Uint8Array([1, 2, 255]),
        counter: 0,
        transports: ["internal", "hybrid"],
        name: "My phone",
        createdAt: new Date(AT.getTime() + minutes * 60_000),
      });
      await store.addPasskey(passkey("lost", 0));
      await store.addPasskey(passkey("kept", 1));
      await store.usePasskey("lost", 4_000_000_000, AT);
      const found = await store.findPasskey("lost");
      expect(found).toMatchObject({
        counter: 4_000_000_000,
        transports: ["internal", "hybrid"],
        lastUsedAt: AT,
      });
      expect([...(found?.publicKey ?? [])]).toEqual([1, 2, 255]);

      const start = (tokenHash: string, passkeyId: string | null) =>
        store.createSession({
          tokenHash,
          signedInWith: passkeyId === null ? "google" : "passkey",
          passkeyId,
          createdAt: AT,
          lastUsedAt: AT,
          expiresAt: new Date(AT.getTime() + 1000),
        });
      const [byPasskey, byGoogle, other] = ["1", "2", "3"].map((one) => one.repeat(64));
      await start(byPasskey!, "lost");
      await start(byGoogle!, null);
      await store.setSessionPasskey(byGoogle!, "lost");
      await start(other!, "kept");

      await store.removePasskey("lost", AT);
      expect(await store.findPasskey("lost")).toBeNull();
      expect((await store.listPasskeys()).map(({ id }) => id)).toEqual(["kept"]);
      expect(await store.findSession(byPasskey!)).toBeNull();
      expect(await store.findSession(byGoogle!)).toBeNull();
      expect(await store.findSession(other!)).toMatchObject({ passkeyId: "kept" });
    });

    it("reads the week's costs by Toronto day, project and role", async () => {
      const { insights } = await store.readRecords(AT);
      expect(insights.costs).toEqual([
        { day: "2026-12-14", projectId: ids.project, bot: "qa", usd: 0.5 },
        { day: "2026-12-20", projectId: ids.project, bot: "developer", usd: 0.75 },
      ]);
    });

    it("reads the runner's daily reports, newest first", async () => {
      const report = {
        movedForward: 3,
        waitingForDidi: 1,
        blockingForDidi: 1,
        longestWaitMinutes: 2940,
        spentUsd: 1.25,
        scans: 2,
        scansFailed: 1,
        scanFindings: 4,
        scanNewIdeas: 1,
      };
      const runner = new pg.Pool({
        connectionString: databaseUrl,
        max: 1,
        options: "-c role=factory_runner",
      });
      try {
        const runnerStore = createPostgresStore(runner);
        for (const [day, movedForward] of [
          ["2026-12-19", 1],
          ["2026-12-20", 3],
        ] as const)
          await runnerStore.insertDailyReport({
            ...report,
            id: randomUUID(),
            madeAt: new Date(`${day}T11:00:00Z`),
            movedForward,
          });
        await expect(
          runner.query("update factory.daily_checks set moved_forward = 9"),
        ).rejects.toThrow();
      } finally {
        await runner.end();
      }
      const { insights } = await store.readRecords(AT);
      expect(insights.reports).toEqual([
        { ...report, madeAt: new Date("2026-12-20T11:00:00Z") },
        { ...report, movedForward: 1, madeAt: new Date("2026-12-19T11:00:00Z") },
      ]);
    });

    it("reads the days of DeepInfra's bill, the newest reading of each (D-623)", async () => {
      const used = (usd: number) => ({
        model: "maker/one",
        usd,
        requests: 3,
        inputTokens: 10,
        cachedTokens: 5,
        outputTokens: 2,
      });
      const runner = new pg.Pool({
        connectionString: databaseUrl,
        max: 1,
        options: "-c role=factory_runner",
      });
      const bill = { provider: "deepinfra", readAt: AT };
      const days = [
        // Before the days the app shows.
        { ...bill, day: "2026-11-01", models: [used(9)] },
        { ...bill, day: "2026-12-18", models: [] },
        { ...bill, day: "2026-12-19", models: [used(0.25)] },
      ];
      try {
        const runnerStore = createPostgresStore(runner);
        for (const day of days) await runnerStore.saveModelBillDay(day);
        const again = { ...bill, day: "2026-12-19", models: [used(0.75)] };
        await runnerStore.saveModelBillDay(again);
        expect(await runnerStore.listModelBillDays("deepinfra", "2026-12-18")).toEqual([
          days[1],
          again,
        ]);
      } finally {
        await runner.end();
      }
      const { insights } = await store.readRecords(AT);
      expect(insights.usage.deepInfraDays).toEqual([
        { day: "2026-12-18", models: [] },
        { day: "2026-12-19", models: [used(0.75)] },
      ]);
    });

    it("reads DigitalOcean's newest bills and the servers' last week (D-649)", async () => {
      const runner = new pg.Pool({
        connectionString: databaseUrl,
        max: 1,
        options: "-c role=factory_runner",
      });
      const bill = (month: string, usd: number) => ({
        month,
        usd,
        taxUsd: 1.5,
        billedThrough: new Date(`${month}-15T00:00:00Z`),
      });
      const step = (at: string, idle: number) => ({ at, memoryGb: 1.61, idle });
      const day = (server: string, date: string, idle: number) => ({
        server,
        day: date,
        steps: [
          step(`${date}T05:00:00.000Z`, idle),
          step(`${date}T08:00:00.000Z`, idle),
        ],
        hosts: ["634288006", "629935030"],
        readAt: AT,
      });
      try {
        const runnerStore = createPostgresStore(runner);
        for (const one of [
          bill("2026-10", 9),
          bill("2026-11", 38.93),
          bill("2026-12", 2),
          // Read again the next day.
          bill("2026-12", 52.81),
        ]) {
          await runnerStore.saveHostingBill({
            ...one,
            provider: "digitalocean",
            readAt: AT,
          });
        }
        const days = [
          day("agents", "2026-12-19", 0.9),
          day("platform", "2026-12-19", 0.8),
          day("platform", "2026-12-20", 0.7),
        ];
        // Before the week the app shows.
        await runnerStore.saveServerUseDay(day("platform", "2026-12-01", 0.1));
        await runnerStore.saveServerUseDay(day("platform", "2026-12-20", 0.2));
        for (const one of days) await runnerStore.saveServerUseDay(one);
        expect(await runnerStore.listServerUseDays("2026-12-10")).toEqual(days);
        const { usage } = (await store.readRecords(AT)).insights;
        expect(usage.hostingBills).toEqual([
          bill("2026-12", 52.81),
          bill("2026-11", 38.93),
        ]);
        expect(usage.serverUse).toEqual([
          { server: "agents", steps: days[0]?.steps },
          {
            server: "platform",
            steps: [...(days[1]?.steps ?? []), ...(days[2]?.steps ?? [])],
          },
        ]);
      } finally {
        await runner.end();
      }
    });

    it("reads each project's health as the runner last stored it (D-662)", async () => {
      const runner = new pg.Pool({
        connectionString: databaseUrl,
        max: 1,
        options: "-c role=factory_runner",
      });
      try {
        const [project] = (await store.readRecords(AT)).projects;
        const health = {
          projectId: project!.id,
          mainPasses: null,
          pullRequests: [
            {
              number: 35,
              title: "Bump four packages",
              isUpdate: true,
              openedAt: "2026-12-20T15:43:11.000Z",
              passes: false,
            },
          ],
          securityHoles: 0,
          codeFindings: null,
          readAt: AT,
        };
        const runnerStore = createPostgresStore(runner);
        await runnerStore.saveProjectHealth({
          ...health,
          mainPasses: true,
          pullRequests: [],
          codeFindings: 2,
          readAt: new Date(AT.getTime() - 60_000),
        });
        await runnerStore.saveProjectHealth(health);
        expect((await store.readRecords(AT)).health).toEqual([health]);
      } finally {
        await runner.end();
      }
    });

    it("reads the latest runs, moves, deliveries and scans for the log", async () => {
      const { latest } = (await store.readRecords(AT)).insights;
      expect(latest.runs.map(({ bot, title }) => [bot, title])).toEqual([
        ["developer", "The code"],
        ["developer", "The code"],
        ["qa", "The code"],
        ["qa", "The code"],
      ]);
      expect(latest.runs[0]).toMatchObject({
        project: "notes",
        model: "maker/model-1",
        outcome: null,
        costUsd: null,
      });
      expect(latest.moves).toHaveLength(5);
      expect(latest.moves[0]).toMatchObject({ mode: "dry_run", title: "The code" });
      expect(latest.deliveries).toEqual([
        {
          id: "delivery-1",
          eventType: "pull_request",
          repository: "example/notes",
          outcome: "recorded",
          reason: null,
          at: AT,
        },
      ]);
      expect(latest.scans).toMatchObject([{ project: "notes", outcome: "scanned" }]);
      expect(JSON.stringify(latest)).not.toContain("not for the app");
    });

    it("adds up each model's use from the runs, the chat and the weekly model test", async () => {
      const tokens = JSON.stringify({ uncachedInput: 10, cachedInput: 90, output: 5 });
      const model = "maker/model-used";
      const ended = { ended_at: "2026-12-20T12:05:00Z", outcome: "success" };
      const usedRun = { ...ended, model, cost_usd: 0.5, turns: 3, tokens };
      await agentRun("qa", "2026-12-20T12:00:00Z", usedRun);
      // This one ended with no cost, turns or tokens recorded.
      await agentRun("qa", "2026-12-20T12:00:00Z", { ...ended, model: "maker/none" });
      // The main chat belongs to no project.
      await insert("chat_calls", {
        id: randomUUID(),
        chat_id: "main",
        persona: "product",
        provider: "deepinfra",
        model,
        tier: "standard",
        requests: 1,
        tokens,
        cost_usd: 0.125,
        at: "2026-12-20T12:00:00Z",
      });
      const job = randomUUID();
      await insert("model_eval_jobs", {
        id: job,
        week_start: "2026-12-20",
        started_at: "2026-12-20T07:00:00Z",
        deadline_at: "2026-12-21T12:00:00Z",
        baseline: false,
        cap_usd: 10,
        spent_before_usd: 0,
        plan: JSON.stringify([{ model }]),
        recorded_by: "runner:weekly-model-test",
      });
      await insert("model_eval_results", {
        id: randomUUID(),
        job_id: job,
        seq: 1,
        case_id: "qa-a-case",
        case_version: 1,
        role: "qa",
        model,
        provider: "deepinfra",
        tier: "flex",
        baseline: false,
        outcome: "unusable",
        reason: "no_answer",
        turns: 2,
        tokens,
        cost_usd: 0.25,
        minutes: 1,
        recorded_by: "runner:weekly-model-test",
        recorded_at: "2026-12-20T12:00:00Z",
      });
      // Neither the holdout nor Claude's baseline is a score the app shows (D-554).
      for (const [seq, over] of [
        { outcome: "correct", reason: "matched", facts: "{}" },
        { case_set: "holdout" },
        { baseline: true },
        { outcome: "skipped", reason: "cap_reached" },
      ].entries())
        await insert("model_eval_results", {
          id: randomUUID(),
          job_id: job,
          seq: seq + 2,
          case_id: "qa-a-case",
          case_version: 1,
          role: "qa",
          model: "maker/tested",
          provider: "deepinfra",
          tier: "flex",
          baseline: false,
          outcome: "unusable",
          reason: "no_answer",
          turns: 0,
          tokens: "{}",
          cost_usd: 0,
          minutes: 1,
          recorded_by: "runner:weekly-model-test",
          recorded_at: "2026-12-20T12:00:00Z",
          ...over,
        });
      const { usage, team } = (await store.readRecords(AT)).insights;
      expect(team.modelTest).toEqual([
        { model: "maker/tested", correct: 1, total: 1, usd: 0 },
        { model, correct: 0, total: 1, usd: 0.25 },
      ]);
      // By week and job, with Claude's baseline to compare with, and still never the holdout.
      const tested = { job: "qa", baseline: false, total: 1 };
      expect(team.modelTestWeeks).toEqual([
        {
          week: "2026-12-20",
          results: [
            { ...tested, model: "maker/tested", correct: 1, usd: 0 },
            { ...tested, model: "maker/tested", baseline: true, correct: 0, usd: 0 },
            { ...tested, model, correct: 0, usd: 0.25 },
          ],
        },
      ]);
      expect(team.modelsInUse).toEqual([
        { job: "chat", model: "deepseek-ai/DeepSeek-V4-Pro-0813" },
        { job: "council", model: "deepseek-ai/DeepSeek-V4.1-Flash-1017" },
        { job: "designer", model: "MiniMaxAI/MiniMax-M3" },
        { job: "developer", model: "Qwen/Qwen3-Coder-480B-A35B-Instruct-Turbo" },
        { job: "platform", model: "Qwen/Qwen3-Coder-480B-A35B-Instruct-Turbo" },
        { job: "qa", model: "deepseek-ai/DeepSeek-V4.1-Flash-1017" },
        { job: "triage", model: "moonshotai/Kimi-K2.6" },
      ]);
      const of = (
        projectId: string | null,
        isModelTest: boolean,
        usd: number,
        requests: number,
      ) => ({
        day: "2026-12-20",
        model,
        projectId,
        isModelTest,
        usd,
        requests,
        inputTokens: 100,
        cachedTokens: 90,
        outputTokens: 5,
      });
      const counted = usage.counted.filter((use) => use.model !== "maker/model-1");
      expect(counted).toHaveLength(3);
      expect(counted).toEqual(
        expect.arrayContaining([
          of(ids.project, false, 0.5, 3),
          of(null, false, 0.125, 1),
          of(null, true, 0.25, 2),
        ]),
      );
    });

    it("counts what QA passed and sent back, and the runs that finished", async () => {
      await owner.query("begin");
      const day = -24 * 60;
      await move("in_qa_review", "in_development", day);
      await move("in_qa_review", "building_components", day);
      await move("in_qa_review", "verifying_on_staging", day);
      await move("in_qa_review", "verifying_on_staging", day, "dry_run");
      await move("in_qa_review", "cancelled", day);
      const ended = { ended_at: "2026-12-10T12:05:00Z", model: "maker/team" };
      const started = "2026-12-10T12:00:00Z";
      await agentRun("designer", started, {
        ...ended,
        outcome: "success",
        cost_usd: 0.5,
      });
      await agentRun("designer", started, { ...ended, outcome: "fail" });
      await agentRun("designer", started, { ...ended, outcome: "cancelled" });
      await agentRun("developer", started, {
        ...ended,
        outcome: "success",
        cost_usd: 0.25,
        task_type: "developer:infra",
      });
      await owner.query("commit");
      const { team } = (await store.readRecords(AT)).insights;
      expect(team.reviews.at(-1)).toMatchObject({ passed: 1, sentBack: 2 });
      expect(team.runs.filter((run) => run.model === "maker/team")).toEqual([
        { bot: "designer", model: "maker/team", finished: 1, ended: 2, usd: 0.5 },
        {
          bot: "developer:infra",
          model: "maker/team",
          finished: 1,
          ended: 1,
          usd: 0.25,
        },
      ]);
    });

    describe("the settings Didi changes (migration 0052, D-601)", () => {
      const pause = (projectId: string, paused: boolean) =>
        store.changeSetting({ key: "paused_projects", value: { projectId, paused } });
      const settingOf = async (key: string) =>
        (await owner.query("select value from factory.settings where key = $1", [key]))
          .rows[0].value as unknown;

      it("takes its keys within their bounds, and logs who changed them", async () => {
        const changes = [
          { key: "kill_switch", value: true },
          { key: "kill_switch", value: false },
          { key: "stall_phone_alert_after_minutes", value: 1440 },
          { key: "failure_threshold", value: 5 },
          { key: "daily_spend_call_usd", value: 12.5 },
        ];
        for (const change of changes) {
          expect(await store.changeSetting(change)).toBe(true);
          expect(await settingOf(change.key)).toEqual(change.value);
        }
        // The same value again is no change.
        await store.changeSetting(changes.at(-1)!);
        const { rows } = await owner.query(
          "select key, new_value as value from factory.settings_log where changed_by = 'didi:app' order by id",
        );
        expect(rows).toEqual(changes);
      });

      it("pauses and lifts one project without touching another's pause", async () => {
        const other = randomUUID();
        await owner.query(
          "insert into factory.settings (key, value, updated_by, updated_at) values ('paused_projects', $1, 'test', now()) on conflict (key) do update set value = excluded.value, updated_by = 'test'",
          [JSON.stringify([other])],
        );
        expect(await pause(ids.project, true)).toBe(true);
        expect(await pause(ids.project, true)).toBe(true);
        expect(await settingOf("paused_projects")).toEqual([other, ids.project]);
        expect(await pause(ids.project, false)).toBe(true);
        expect(await settingOf("paused_projects")).toEqual([other]);
        expect(await pause(randomUUID(), true)).toBe(false);
      });

      it.each([
        ["dry_run", false],
        ["model_routing_policy", {}],
        ["a_new_key", 1],
        ["kill_switch", "true"],
        ["kill_switch", null],
        ["paused_projects", []],
        ["paused_projects", { projectId: "x", paused: "yes" }],
        ["stall_phone_alert_after_minutes", 4],
        ["failure_threshold", 2.5],
        ["failure_threshold", "3"],
        ["daily_spend_call_usd", 1001],
      ])("refuses %s as %j", async (key, value) => {
        await expect(store.changeSetting({ key, value })).rejects.toThrow(
          /must be|outside its bounds|cannot change|takes one project/,
        );
      });
    });

    describe("the model of a tested job (migration 0069, D-667)", () => {
      const PRO = "deepseek-ai/DeepSeek-V4-Pro-0813";
      const FLASH = "deepseek-ai/DeepSeek-V4.1-Flash-1017";
      const KIMI = "moonshotai/Kimi-K2.6";
      let original: Record<string, Json>;
      let settings: Record<string, Json>;

      const readSettings = async (): Promise<Record<string, Json>> =>
        Object.fromEntries(
          (await owner.query("select key, value from factory.settings")).rows.map(
            ({ key, value }) => [key, value],
          ),
        );
      const setSetting = (key: string, value: Json) =>
        owner.query(
          "update factory.settings set value = $2, updated_by = 'test' where key = $1",
          [key, JSON.stringify(value)],
        );
      const choices = async () =>
        (await store.readRecords(AT)).insights.team.modelChoices;
      const routeOf = async (taskType: string) => {
        const now = await readSettings();
        return chooseRoute({
          role: taskType === "qa:review" ? "qa" : (taskType as "triage" | "council"),
          taskType,
          earlierRuns: [],
          settings: {
            policy: now.model_routing_policy!,
            catalog: now.model_catalog!,
            providers: now.model_providers_approved!,
            outputNeeds: now.model_output_token_needs!,
          },
        });
      };

      beforeEach(async () => {
        original = await readSettings();
        // The three jobs that 0069 was written for; the others have tests of their own below.
        await setSetting("model_eval", MIGRATED_MODEL_EVAL);
        settings = await readSettings();
      });
      afterEach(async () => {
        for (const key of ["model_routing_policy", "model_catalog", "model_eval"])
          await setSetting(key, original[key]!);
      });

      it("may be any model that the weekly test tests for that job", async () => {
        const all = [PRO, FLASH, KIMI];
        expect(await choices()).toEqual(
          ["council", "qa", "triage"].flatMap((job) =>
            all.map((model) => ({ job, model })),
          ),
        );
      });

      it("is one the runner then starts the job on, with the service level the job had", async () => {
        for (const { job, model } of await choices()) {
          const taskType = EVAL_TASK_TYPES[job];
          const before = await routeOf(taskType);
          expect(await store.useModel({ job, model })).toBe(true);
          const after = await routeOf(taskType);
          expect(after).toMatchObject({ routed: true, route: { model } });
          expect(after.routed && after.route.tier).toBe(
            before.routed && before.route.tier,
          );
        }
      });

      it("changes nothing else, and the log says that Didi did it", async () => {
        await store.useModel({ job: "triage", model: FLASH });
        const before = settings.model_routing_policy as unknown as RoutingPolicy;
        const after = (await readSettings())
          .model_routing_policy as unknown as RoutingPolicy;
        expect(after.version).not.toBe(before.version);
        expect(after).toEqual({
          ...before,
          version: after.version,
          taskTypes: {
            ...before.taskTypes,
            triage: {
              ...before.taskTypes.triage,
              candidates: [{ provider: "deepinfra", model: FLASH, tier: "standard" }],
            },
          },
        });
        const { rows } = await owner.query(
          "select changed_by as by from factory.settings_log where key = 'model_routing_policy' order by id desc limit 1",
        );
        expect(rows).toEqual([{ by: "didi:app" }]);
        // The model it has already is no change.
        await store.useModel({ job: "triage", model: FLASH });
        expect((await readSettings()).model_routing_policy).toEqual(after);
      });

      it("takes Standard when the model has not the job's service level", async () => {
        const catalog = structuredClone(settings.model_catalog) as unknown as {
          models: Record<string, { tiers: string[] }>;
        };
        catalog.models[KIMI]!.tiers = ["standard"];
        await setSetting("model_catalog", catalog as unknown as Json);
        await store.useModel({ job: "council", model: KIMI });
        expect(await routeOf("council")).toMatchObject({
          route: { model: KIMI, tier: "standard" },
        });
      });

      it("is never of the family that builds the work, for QA", async () => {
        const policy = structuredClone(
          settings.model_routing_policy,
        ) as unknown as RoutingPolicy;
        policy.taskTypes["designer"]!.candidates[0]!.model = KIMI;
        await setSetting("model_routing_policy", policy as unknown as Json);
        const models = (await choices())
          .filter(({ job }) => job === "qa")
          .map(({ model }) => model);
        expect(models).toEqual([PRO, FLASH]);
        expect(await store.useModel({ job: "qa", model: KIMI })).toBe(false);
        expect(await store.useModel({ job: "triage", model: KIMI })).toBe(true);
      });

      describe("for the chat and the building jobs, once the test covers them (migration 0070, D-668)", () => {
        const MINIMAX = "MiniMaxAI/MiniMax-M3";
        const BUILDERS = ["developer", "platform", "designer"];

        beforeEach(async () => {
          const test = structuredClone(settings.model_eval) as unknown as {
            weekly: object[];
          };
          test.weekly = [PRO, FLASH, KIMI, MINIMAX].map((model) => ({
            model,
            provider: "deepinfra",
            tier: "flex",
            roles: ["chat", ...BUILDERS],
          }));
          await setSetting("model_eval", test as unknown as Json);
        });

        it("offers the builders no model of the family that reviews them", async () => {
          const all = await choices();
          const of = (wanted: string) =>
            all.filter(({ job }) => job === wanted).map(({ model }) => model);
          expect(of("chat")).toEqual([MINIMAX, PRO, FLASH, KIMI]);
          for (const job of BUILDERS) expect(of(job), job).toEqual([MINIMAX, KIMI]);
          expect(await store.useModel({ job: "developer", model: FLASH })).toBe(false);
        });

        it("changes one job alone, and the chat stays on Standard", async () => {
          expect(await store.useModel({ job: "platform", model: KIMI })).toBe(true);
          expect(await store.useModel({ job: "chat", model: FLASH })).toBe(true);
          const { taskTypes } = (await readSettings())
            .model_routing_policy as unknown as RoutingPolicy;
          const before = (settings.model_routing_policy as unknown as RoutingPolicy)
            .taskTypes;
          expect(taskTypes["developer:infra"]?.candidates[0]?.model).toBe(KIMI);
          expect(taskTypes["developer:code"]).toEqual(before["developer:code"]);
          expect(taskTypes.chat?.candidates).toEqual([
            { provider: "deepinfra", model: FLASH, tier: "standard" },
          ]);
        });
      });

      it.each([
        ["resold", { resold: true }],
        ["with a cap below what the job needs", { maxOutputTokens: 8000 }],
        ["without a price", { pricePerMTok: {} }],
      ])("is never one %s", async (_what, over) => {
        const catalog = structuredClone(settings.model_catalog) as unknown as {
          models: Record<string, object>;
        };
        Object.assign(catalog.models[FLASH]!, over);
        await setSetting("model_catalog", catalog as unknown as Json);
        expect((await choices()).map(({ model }) => model)).not.toContain(FLASH);
        expect(await store.useModel({ job: "council", model: FLASH })).toBe(false);
      });

      it("is not one that the test does not test, and no other job changes", async () => {
        const claude = "claude-opus-5-5";
        expect(await store.useModel({ job: "qa", model: claude })).toBe(false);
        for (const job of ["chat", "developer:code", "qa:review"]) {
          expect(
            await store.useModel({ job, model: FLASH } as unknown as AppModelInUse),
          ).toBe(false);
        }
        expect(await readSettings()).toEqual(settings);
      });
    });

    // Every statement here must be refused by the database itself.
    it.each([
      ["move an item", "update factory.nodes set state = 'done'"],
      ["add an item", "insert into factory.nodes (id) values (gen_random_uuid())"],
      ["answer a request", "update factory.gate_requests set status = 'answered'"],
      ["take back an answer", "delete from factory.app_answers"],
      ["change an answer", "update factory.app_answers set words = ''"],
      ["take back a closure", "delete from factory.app_closures"],
      ["change a setting", "update factory.settings set value = 'true'"],
      ["extend a session", "update factory.app_sessions set expires_at = now()"],
      ["swap a passkey's key", "update factory.app_passkeys set public_key = ''"],
      ["read an approval link", "select approval_url from factory.gate_requests"],
      ["read an item's body", "select body from factory.nodes"],
      ["read the run tokens", "select token_hash from factory.run_tokens"],
      ["read decisions", "select id from factory.decisions"],
      ["read evidence", "select id from factory.evidence"],
      ["read what a scan found", "select summary from factory.scans"],
      ["read why an item moved", "select reason from factory.transitions"],
      ["read the model test's cases", "select case_id from factory.model_eval_results"],
      ["read the model test's plan", "select plan from factory.model_eval_jobs"],
      ["read a run's transcript link", "select transcript_ref from factory.runs"],
      ["change a bill", "update factory.model_bill_days set models = '[]'"],
      ["change what hosting cost", "update factory.hosting_bills set usd = 0"],
      ["change a server's use", "update factory.server_use_days set steps = '[]'"],
      [
        "change a project's health",
        "update factory.project_health set security_holes = 0",
      ],
      [
        "add a daily report",
        "insert into factory.daily_checks (id) values (gen_random_uuid())",
      ],
    ])("may not %s", async (_what, sql) => {
      await expect(app.query(sql)).rejects.toThrow(/permission denied/);
    });

    it("may not remove rows from any table", async () => {
      const { rows } = await owner.query(
        `select table_name from information_schema.table_privileges
         where grantee = 'factory_app' and privilege_type in ('DELETE', 'TRUNCATE')`,
      );
      expect(rows).toEqual([]);
    });
  },
);

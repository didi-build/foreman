// Seam: database integration (docs/test-plan.md, build plan M3.2). Dispatch admission, the model
// route recorded with its decision record (ADR 0114), run ends and the usage-exhausted wait on the
// real Postgres store, as the factory_runner role. The concurrency tests start several dispatches
// at once on separate connections and check that the admission lock lets only the allowed number
// through.
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { GUARDS } from "../../src/core/guards/index.ts";
import type { Clock, IdSource } from "../../src/core/library.ts";
import { createRunStart } from "../../src/core/run-start.ts";
import { ROUTING_SETTINGS } from "../../src/core/routing.ts";
import { hashRunToken } from "../../src/core/run-tokens.ts";
import {
  DEEPSEEK_FLASH,
  deepSeekFlashRunPrice,
  FIRST_APPROVED_PROVIDERS,
  KIMI,
  kimiRunPrice,
  MINIMAX,
  miniMaxRunPrice,
  QWEN_CODER,
  qwenCoderRunPrice,
  SEEDED_MODEL_CATALOG,
  SEEDED_OUTPUT_TOKEN_NEEDS,
  SEEDED_ROUTING_POLICY,
  TEST_TASK_TYPES,
} from "../../src/core/routing-testing.ts";
import {
  createRuns,
  REHEARSAL_RUN_LIMITS,
  runCapacityLimits,
  type DispatchRequest,
  type DispatchResult,
  type Runs,
} from "../../src/core/runs.ts";
import type { AgentRole, Json, Store } from "../../src/core/store.ts";
import {
  applyMigrations,
  readMigrations,
} from "../../src/adapters/store-postgres/migrate.ts";
import { createPostgresStore } from "../../src/adapters/store-postgres/store.ts";
import { machine2 } from "../reconcile-fixture.ts";
import { adminUrl, createTestDatabase, dropTestDatabase } from "./database.ts";

const DB = `foreman_runs_test_${process.pid}`;
const HEAD = "d".repeat(40);
const START = Date.UTC(2026, 9, 30, 9, 0, 0);

let now = START;
const clock: Clock = { now: () => new Date(now) };
let counter = 0;
const ids: IdSource = {
  next: () => `40000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`,
};

let tokenCount = 0;
/** A fresh token hash for each dispatch. The token itself is generated here and never kept. */
const credential = () => ({ tokenHash: hashRunToken(`db-test-token-${++tokenCount}`) });

const admittedCount = (results: DispatchResult[]): number =>
  results.filter((r) => r.admitted).length;

describe.skipIf(!adminUrl)(
  "runs on Postgres (database integration, build plan M3.2)",
  () => {
    let pool: pg.Pool;
    let store: Store;
    let runs: Runs;

    const setting = (key: string, value: Json) =>
      store.setSetting({ key, value, updatedBy: "test", updatedAt: clock.now() });

    async function project(): Promise<string> {
      const id = ids.next();
      await store.insertProject({
        id,
        slug: `p${counter}`,
        name: "Project",
        repo: "didi-build/rehearsal",
        linearProjectId: null,
        galleryPathOverride: null,
        privilegedPathsExtra: [],
        prodRequiresApproval: false,
        stagingUrl: null,
        deployTarget: "cloudflare",
        createdAt: clock.now(),
      });
      return id;
    }

    async function item(projectId: string, state = "in_development"): Promise<string> {
      const id = ids.next();
      const at = clock.now();
      await store.insertNode({
        id,
        projectId,
        type: "work_item",
        track: "code",
        state,
        substate: null,
        ownerRole: "developer",
        title: "Item",
        body: {},
        hold: false,
        agentReady: true,
        stale: false,
        blockedReason: null,
        stateSince: at,
        linearIssueId: null,
        linearStatusSynced: null,
        version: 0,
        createdAt: at,
        updatedAt: at,
      });
      return id;
    }

    const request = (
      nodeId: string,
      role: AgentRole = "developer",
    ): DispatchRequest => ({
      nodeId,
      role,
      runtime: "claude_code",
      botVersion: "v1",
      ...(role === "qa" ? { prNumber: 7, headSha: HEAD } : {}),
      ...(role === "council" ? { questionTopic: `escalation:${nodeId}` } : {}),
    });

    beforeAll(async () => {
      const url = createTestDatabase(DB);
      const owner = new pg.Pool({ connectionString: url, max: 1 });
      await applyMigrations(owner, readMigrations());
      await owner.end();
      pool = new pg.Pool({
        connectionString: url,
        max: 10,
        options: "-c role=factory_runner",
      });
      store = createPostgresStore(pool);
      runs = createRuns({
        store,
        clock,
        ids,
        limits: REHEARSAL_RUN_LIMITS,
        taskTypes: TEST_TASK_TYPES,
      });
      await setting("agent_cluster_max_active_runs", 100);
    });

    // The cluster limit counts every active run, so each test leaves none behind.
    afterEach(async () => {
      for (const run of await store.listActiveRuns()) {
        await runs.recordEnd(run.id, {
          outcome: "cancelled",
          turns: null,
          minutes: null,
          tokens: null,
        });
      }
      await setting("agent_cluster_max_active_runs", 100);
    });

    afterAll(async () => {
      await pool?.end();
      dropTestDatabase(DB);
    });

    it("admits exactly one of several simultaneous dispatches for the same item", async () => {
      for (let round = 0; round < 10; round++) {
        // A project per round, so earlier rounds' runs never reach the Developer limit.
        const nodeId = await item(await project());
        const results = await Promise.all(
          Array.from({ length: 6 }, () => runs.dispatch(request(nodeId), credential())),
        );
        expect(admittedCount(results)).toBe(1);
        expect(results.filter((r) => !r.admitted).map((r) => r.reason)).toEqual(
          Array(5).fill("item_has_active_run"),
        );
        expect(await store.listRuns({ nodeId })).toHaveLength(1);
      }
    });

    it("admits only the last Developer slot when several dispatches race for it", async () => {
      for (let round = 0; round < 10; round++) {
        const projectId = await project();
        for (let i = 0; i < 2; i++) {
          expect(
            (await runs.dispatch(request(await item(projectId)), credential()))
              .admitted,
          ).toBe(true);
        }
        const nodes = await Promise.all(
          Array.from({ length: 6 }, () => item(projectId)),
        );
        const results = await Promise.all(
          nodes.map((n) => runs.dispatch(request(n), credential())),
        );
        expect(admittedCount(results)).toBe(1);
        const developers = (await store.listActiveRuns()).filter(
          (r) => r.projectId === projectId && r.bot === "developer",
        );
        expect(developers).toHaveLength(3);
      }
    });

    it("admits only the last cluster slot when projects race for it", async () => {
      await setting("agent_cluster_max_active_runs", 1);
      const nodes = await Promise.all(
        Array.from({ length: 4 }, async () => item(await project())),
      );
      const results = await Promise.all(
        nodes.map((n) => runs.dispatch(request(n, "triage"), credential())),
      );
      expect(admittedCount(results)).toBe(1);
      expect(await store.listActiveRuns()).toHaveLength(1);
    });

    it("gives one QA run for duplicate events that arrive together", async () => {
      const nodeId = await item(await project());
      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          runs.dispatch(request(nodeId, "qa"), credential()),
        ),
      );
      expect(admittedCount(results)).toBe(1);
      expect(results.filter((r) => !r.admitted).map((r) => r.reason)).toEqual(
        Array(3).fill("qa_duplicate"),
      );
      const [qa] = await store.listRuns({ nodeId });
      expect(qa).toMatchObject({ prNumber: 7, headSha: HEAD, bot: "qa" });
    });

    it("records a usage_exhausted end with its cause and retry-after, and resumes after the wait", async () => {
      const nodeId = await item(await project());
      const started = await runs.dispatch(request(nodeId), credential());
      if (!started.admitted) throw new Error(started.reason);
      expect(started.run.budget).toEqual({ maxTurns: 100, maxMinutes: 50, maxUsd: 5 });
      expect(
        await runs.recordEnd(started.run.id, {
          outcome: "usage_exhausted",
          usageExhaustedCause: "out_of_credit",
          retryAfterSeconds: 3600,
          turns: 3,
          minutes: 1.25,
          tokens: { uncachedInput: 500, cachedInput: 20000, output: 300 },
        }),
      ).toBe(true);
      expect(await store.getRun(started.run.id)).toMatchObject({
        outcome: "usage_exhausted",
        usageExhaustedCause: "out_of_credit",
        retryAfterSeconds: 3600,
        minutes: 1.25,
        // The core's figure at Qwen3 Coder's Standard price, since the end reports no served
        // tier: 500 x 0.3 + 20000 x 0.1 + 300 x 1, per million.
        costUsd: 0.00245,
        tokens: { uncachedInput: 500, cachedInput: 20000, output: 300 },
      });
      expect(await store.listActiveRuns()).toEqual([]);
      // The seeded wait is 30 minutes; the provider's hour is longer, so it wins.
      now += 59 * 60_000;
      expect(await runs.dispatch(request(nodeId), credential())).toEqual({
        admitted: false,
        reason: "usage_exhausted_wait",
      });
      now += 60_000;
      expect((await runs.dispatch(request(nodeId), credential())).admitted).toBe(true);
    });

    it("seeds the Flex capacity bounds, which the runner reads (migrations 0007 and 0009)", async () => {
      expect((await store.getSetting("flex_capacity_retries"))?.value).toBe(3);
      // 0007 seeds 5; 0009 raises it to 6, OpenCode's requests on one Flex 429 (D-223).
      expect((await store.getSetting("max_rejected_model_requests"))?.value).toBe(6);
      expect(await runCapacityLimits(store)).toEqual({
        flexCapacityRetries: 3,
        maxRejectedModelRequests: 6,
      });
    });

    it("records a capacity end with what the runtime measured, and takes the next candidate at once (ADR 0114)", async () => {
      const policy = SEEDED_ROUTING_POLICY;
      await setting(ROUTING_SETTINGS.policy, {
        ...policy,
        taskTypes: {
          ...policy.taskTypes,
          "developer:code": {
            candidates: [
              { provider: "anthropic", model: "claude-sonnet-5-5", tier: "standard" },
              { provider: "anthropic", model: "claude-opus-5-5", tier: "standard" },
            ],
            onCapacity: "next_candidate",
          },
        },
      });
      try {
        const nodeId = await item(await project());
        const first = await runs.dispatch(request(nodeId), credential());
        if (!first.admitted) throw new Error(first.reason);
        await runs.recordEnd(first.run.id, {
          outcome: "usage_exhausted",
          usageExhaustedCause: "capacity",
          turns: 4,
          minutes: 6,
          tokens: null,
          serviceTierServed: "standard",
          capacityRetries: 3,
          capacityWaitSeconds: 210,
          firstTokenMs: null,
          reportedCostUsd: 0.12,
        });
        expect(await store.getRun(first.run.id)).toMatchObject({
          usageExhaustedCause: "capacity",
          serviceTierServed: "standard",
          capacityRetries: 3,
          capacityWaitSeconds: 210,
          firstTokenMs: null,
          reportedCostUsd: 0.12,
        });
        const next = await runs.dispatch(request(nodeId), credential());
        if (!next.admitted) throw new Error(next.reason);
        expect(next.run.model).toBe("claude-opus-5-5");
        const records = await pool.query(
          `select output from factory.decision_point_records
           where node_id = $1 and decision_point = 'model_route' order by recorded_at, id`,
          [nodeId],
        );
        expect(records.rows.at(-1)?.output).toMatchObject({
          model: "claude-opus-5-5",
          afterCapacity: "next_candidate",
        });
      } finally {
        await setting(ROUTING_SETTINGS.policy, policy);
      }
    });

    it("seeds the routing policy, catalog, approved providers and output needs (migrations 0005, 0019, 0024 to 0027, 0029, 0038 and 0039)", async () => {
      const value = async (key: string) => (await store.getSetting(key))?.value;
      expect(await value(ROUTING_SETTINGS.policy)).toEqual(SEEDED_ROUTING_POLICY);
      expect(await value(ROUTING_SETTINGS.catalog)).toEqual(SEEDED_MODEL_CATALOG);
      expect(await value(ROUTING_SETTINGS.providers)).toEqual(FIRST_APPROVED_PROVIDERS);
      expect(await value(ROUTING_SETTINGS.outputNeeds)).toEqual(
        SEEDED_OUTPUT_TOKEN_NEEDS,
      );
    });

    // The Developer's default task type, and developer:infra asked for by name.
    it.each([
      ["developer", "developer:code", false],
      ["developer", "developer:infra", true],
    ] as const)(
      "routes a %s run (%s) to Qwen3 Coder on DeepInfra Flex and prices its Flex end at the Flex price (migration 0024, D-421)",
      async (role, taskType, asked) => {
        const nodeId = await item(await project());
        const result = await runs.dispatch(
          { ...request(nodeId, role), ...(asked ? { taskType } : {}) },
          credential(),
        );
        if (!result.admitted) throw new Error(result.reason);
        expect(await store.getRun(result.run.id)).toMatchObject({
          model: QWEN_CODER,
          taskType,
          provider: "deepinfra",
          modelFamily: "qwen",
          serviceTierRequested: "flex",
          // 0026 has since moved QA, the Council and Triage (D-425), 0029 moved Triage back and
          // set QA independence to family (D-451, D-452), 0038 routed QA's visual comparison
          // (D-525), 0039 moved the Designer (D-527), 0040 Triage (D-531) and 0041 removed the
          // visual route (D-551), each with the policy's version.
          routingPolicyVersion: SEEDED_ROUTING_POLICY.version,
          modelCatalogVersion: SEEDED_MODEL_CATALOG.version,
        });
        expect((await store.getRun(result.run.id))?.modelPrice).toEqual(
          qwenCoderRunPrice(),
        );
        await runs.recordEnd(result.run.id, {
          outcome: "success",
          turns: 3,
          minutes: 2,
          tokens: {
            uncachedInput: 500,
            cachedInput: 20000,
            cacheWriteInput: 100,
            output: 300,
          },
          serviceTierServed: "flex",
        });
        // 500 x 0.24 + 20000 x 0.08 + 100 x 0.24 (no cache-write price, so the Flex input rate)
        // + 300 x 0.8, per million.
        expect(await store.getRun(result.run.id)).toMatchObject({
          serviceTierServed: "flex",
          costUsd: 0.001984,
        });
      },
    );

    it("routes a designer run (designer) to MiniMax M3 on DeepInfra Flex and prices its Flex end at the Flex price (migration 0039, D-527)", async () => {
      const nodeId = await item(await project());
      const result = await runs.dispatch(request(nodeId, "designer"), credential());
      if (!result.admitted) throw new Error(result.reason);
      expect(await store.getRun(result.run.id)).toMatchObject({
        model: MINIMAX,
        taskType: "designer",
        provider: "deepinfra",
        modelFamily: "minimax",
        serviceTierRequested: "flex",
        routingPolicyVersion: SEEDED_ROUTING_POLICY.version,
        modelCatalogVersion: SEEDED_MODEL_CATALOG.version,
      });
      expect((await store.getRun(result.run.id))?.modelPrice).toEqual(
        miniMaxRunPrice(),
      );
      await runs.recordEnd(result.run.id, {
        outcome: "success",
        turns: 3,
        minutes: 2,
        tokens: {
          uncachedInput: 500,
          cachedInput: 20000,
          cacheWriteInput: 100,
          output: 300,
        },
        serviceTierServed: "flex",
      });
      // 500 x 0.224 + 20000 x 0.0448 + 100 x 0.224 (no cache-write price, so the Flex input
      // rate) + 300 x 0.88, per million.
      expect(await store.getRun(result.run.id)).toMatchObject({
        serviceTierServed: "flex",
        costUsd: 0.0012944,
      });
    });

    it.each(["qa", "council"] as const)(
      "routes a %s run to DeepSeek V4.1 Flash on DeepInfra Flex and prices its Flex end at the Flex price (migration 0068, D-666)",
      async (role) => {
        const nodeId = await item(await project());
        const result = await runs.dispatch(request(nodeId, role), credential());
        if (!result.admitted) throw new Error(result.reason);
        expect(await store.getRun(result.run.id)).toMatchObject({
          model: DEEPSEEK_FLASH,
          taskType: role === "qa" ? "qa:review" : role,
          provider: "deepinfra",
          modelFamily: "deepseek",
          serviceTierRequested: "flex",
          // 0029 has since moved Triage back and set QA independence to family (D-451, D-452),
          // 0038 routed QA's visual comparison (D-525), 0039 moved the Designer (D-527), 0040
          // Triage (D-531) and 0041 removed the visual route (D-551), each with the policy's
          // version.
          routingPolicyVersion: SEEDED_ROUTING_POLICY.version,
          modelCatalogVersion: SEEDED_MODEL_CATALOG.version,
        });
        expect((await store.getRun(result.run.id))?.modelPrice).toEqual(
          deepSeekFlashRunPrice(),
        );
        await runs.recordEnd(result.run.id, {
          outcome: "success",
          turns: 3,
          minutes: 2,
          tokens: {
            uncachedInput: 500,
            cachedInput: 20000,
            cacheWriteInput: 100,
            output: 300,
          },
          serviceTierServed: "flex",
        });
        // 500 x 0.16 + 20000 x 0.0048 + 100 x 0.16 (no cache-write price, so the Flex input
        // rate) + 300 x 0.48, per million.
        expect(await store.getRun(result.run.id)).toMatchObject({
          serviceTierServed: "flex",
          costUsd: 0.000336,
        });
      },
    );

    it("routes a triage run to Kimi K2.6 on DeepInfra Standard and prices its Standard end at the Standard price (migrations 0040 and 0045, D-531, D-566)", async () => {
      const nodeId = await item(await project());
      const result = await runs.dispatch(request(nodeId, "triage"), credential());
      if (!result.admitted) throw new Error(result.reason);
      expect(await store.getRun(result.run.id)).toMatchObject({
        model: KIMI,
        taskType: "triage",
        provider: "deepinfra",
        modelFamily: "kimi",
        serviceTierRequested: "standard",
        routingPolicyVersion: SEEDED_ROUTING_POLICY.version,
        modelCatalogVersion: SEEDED_MODEL_CATALOG.version,
      });
      expect((await store.getRun(result.run.id))?.modelPrice).toEqual(kimiRunPrice());
      await runs.recordEnd(result.run.id, {
        outcome: "success",
        turns: 3,
        minutes: 2,
        tokens: {
          uncachedInput: 500,
          cachedInput: 20000,
          cacheWriteInput: 100,
          output: 300,
        },
        serviceTierServed: "standard",
      });
      // 500 x 0.75 + 20000 x 0.15 + 100 x 0.75 (no cache-write price, so the Standard input
      // rate) + 300 x 3.5, per million.
      expect(await store.getRun(result.run.id)).toMatchObject({
        serviceTierServed: "standard",
        costUsd: 0.0045,
      });
    });

    it("records the route's price on the run, and prices the end from it after the catalog changes (migration 0008)", async () => {
      const nodeId = await item(await project());
      const result = await runs.dispatch(request(nodeId, "qa"), credential());
      if (!result.admitted) throw new Error(result.reason);
      expect((await store.getRun(result.run.id))?.modelPrice).toEqual(
        deepSeekFlashRunPrice(),
      );
      const catalog = SEEDED_MODEL_CATALOG;
      try {
        // A new catalog version at many times DeepSeek V4.1 Flash's price, set after admission.
        const deepseek = catalog.models[DEEPSEEK_FLASH];
        await setting(ROUTING_SETTINGS.catalog, {
          version: "test.2",
          models: {
            ...catalog.models,
            [DEEPSEEK_FLASH]: {
              ...deepseek,
              pricePerMTok: {
                standard: { input: 13, cachedInput: 1, output: 26 },
                flex: { input: 10.4, cachedInput: 0.8, output: 20.8 },
              },
            },
          },
        });
        await runs.recordEnd(result.run.id, {
          outcome: "success",
          turns: 2,
          minutes: 1,
          tokens: {
            uncachedInput: 1000,
            cachedInput: 4000,
            cacheWriteInput: 4000,
            output: 170,
          },
          serviceTierServed: "standard",
          reportedCostUsd: 0.5,
        });
        // 1000 x 0.2 + 4000 x 0.006 + 4000 x 0.2 (no cache-write price, so the input rate) + 170 x
        // 0.6, per million, at the recorded Standard price.
        expect(await store.getRun(result.run.id)).toMatchObject({
          modelCatalogVersion: catalog.version,
          costUsd: 0.001126,
          reportedCostUsd: 0.5,
        });
      } finally {
        await setting(ROUTING_SETTINGS.catalog, catalog);
      }
      await expect(
        pool.query("update factory.runs set model_price = '[]' where id = $1", [
          result.run.id,
        ]),
      ).rejects.toThrow(/check constraint/);
    });

    it("records the route on the run and its decision record in the admitting transaction", async () => {
      const nodeId = await item(await project());
      const result = await runs.dispatch(request(nodeId, "qa"), credential());
      if (!result.admitted) throw new Error(result.reason);
      expect(await store.getRun(result.run.id)).toMatchObject({
        model: DEEPSEEK_FLASH,
        taskType: "qa:review",
        provider: "deepinfra",
        modelFamily: "deepseek",
        serviceTierRequested: "flex",
        serviceTierServed: null,
        routingPolicyVersion: SEEDED_ROUTING_POLICY.version,
        modelCatalogVersion: SEEDED_MODEL_CATALOG.version,
        capacityRetries: null,
        reportedCostUsd: null,
      });
      const records = await pool.query(
        `select decider_id, confidence, output, input_hash from factory.decision_point_records
         where node_id = $1 and decision_point = 'model_route'`,
        [nodeId],
      );
      expect(records.rows).toHaveLength(1);
      expect(records.rows[0]).toMatchObject({
        decider_id: "model_route_rule_v1",
        confidence: "1",
        output: { runId: result.run.id, model: DEEPSEEK_FLASH, tier: "flex" },
      });
      expect(records.rows[0].input_hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it("writes neither the run nor the record when the record cannot be written", async () => {
      const nodeId = await item(await project());
      const first = await runs.dispatch(request(nodeId, "triage"), credential());
      if (!first.admitted) throw new Error(first.reason);
      await runs.recordEnd(first.run.id, {
        outcome: "success",
        turns: 1,
        minutes: 1,
        tokens: null,
      });
      const existing = await pool.query(
        "select id from factory.decision_point_records where node_id = $1",
        [nodeId],
      );
      // The second dispatch gets a fresh run id, then the existing record's id for its record.
      const runId = ids.next();
      const reused = [runId, existing.rows[0].id as string];
      const clashing = createRuns({
        store,
        clock,
        ids: { next: () => reused.shift() ?? ids.next() },
        limits: REHEARSAL_RUN_LIMITS,
        taskTypes: TEST_TASK_TYPES,
      });
      await expect(
        clashing.dispatch(request(nodeId, "triage"), credential()),
      ).rejects.toThrow();
      expect(await store.getRun(runId)).toBeNull();
      expect(await store.listRuns({ nodeId })).toHaveLength(1);
    });

    it("refuses with no_route and writes nothing when no candidate passes", async () => {
      const nodeId = await item(await project());
      await setting(ROUTING_SETTINGS.providers, { deepinfra: { decision: "D-208" } });
      try {
        expect(await runs.dispatch(request(nodeId), credential())).toMatchObject({
          admitted: false,
          reason: "no_route",
        });
      } finally {
        await setting(ROUTING_SETTINGS.providers, FIRST_APPROVED_PROVIDERS);
      }
      expect(await store.listRuns({ nodeId })).toEqual([]);
      const records = await pool.query(
        "select count(*)::int as n from factory.decision_point_records where node_id = $1",
        [nodeId],
      );
      expect(records.rows[0].n).toBe(0);
    });

    it("stores the token's hash with the run, and revokes it when the run ends (ADR 0102)", async () => {
      const nodeId = await item(await project());
      const { tokenHash } = credential();
      const result = await runs.dispatch(request(nodeId, "qa"), { tokenHash });
      if (!result.admitted) throw new Error(result.reason);
      expect(await store.getRunToken(tokenHash)).toMatchObject({
        runId: result.run.id,
        role: "qa",
        revokedAt: null,
        // QA's 30 minutes (D-480) and the 15-minute margin.
        expiresAt: new Date(now + (30 + 15) * 60_000),
      });
      expect(await runs.recordRunnerEnd(result.run.id, "cancelled")).toBe(true);
      expect((await store.getRunToken(tokenHash))?.revokedAt).toEqual(new Date(now));
      expect(await store.revokeRunToken(result.run.id, new Date(now + 1))).toBe(false);
    });

    it("writes no token when the admitting transaction rolls back", async () => {
      const nodeId = await item(await project());
      const first = await runs.dispatch(request(nodeId, "triage"), credential());
      if (!first.admitted) throw new Error(first.reason);
      await runs.recordRunnerEnd(first.run.id, "cancelled");
      // The same token hash again: the primary key refuses, so the run is not kept either.
      const reused = (
        await pool.query("select token_hash from factory.run_tokens limit 1")
      ).rows[0].token_hash as string;
      await expect(
        runs.dispatch(request(nodeId, "triage"), { tokenHash: reused }),
      ).rejects.toThrow();
      expect(await store.listRuns({ nodeId })).toHaveLength(1);
    });

    it("keeps one handle per run, only while it has not ended (migration 0006)", async () => {
      const nodeId = await item(await project());
      const result = await runs.dispatch(request(nodeId), credential());
      if (!result.admitted) throw new Error(result.reason);
      const id = result.run.id;
      expect(await store.getRunHandle(id)).toBeNull();
      const handle = {
        runtime: "kubernetes",
        runId: id,
        namespace: "foreman-agents-p1",
      };
      expect(await store.setRunHandle(id, handle)).toBe(true);
      expect(await store.setRunHandle(id, { other: true })).toBe(false);
      expect(await store.getRunHandle(id)).toEqual(handle);
      await runs.recordRunnerEnd(id, "cancelled");
      expect(await store.getRunHandle(id)).toEqual(handle);

      const ended = await runs.dispatch(request(nodeId), credential());
      if (!ended.admitted) throw new Error(ended.reason);
      await runs.recordRunnerEnd(ended.run.id, "fail");
      expect(await store.setRunHandle(ended.run.id, handle)).toBe(false);
      expect(await store.getRunHandle(ended.run.id)).toBeNull();
    });

    it("refuses a handle that is not a JSON object (migration 0006)", async () => {
      const nodeId = await item(await project());
      const result = await runs.dispatch(request(nodeId), credential());
      if (!result.admitted) throw new Error(result.reason);
      await expect(store.setRunHandle(result.run.id, "a string")).rejects.toThrow(
        /check constraint/,
      );
      const column = await pool.query(
        `select data_type from information_schema.columns
         where table_schema = 'factory' and table_name = 'runs' and column_name = 'handle'`,
      );
      expect(column.rows).toEqual([{ data_type: "jsonb" }]);
    });

    describe("recording a start (build plan M3.2, ADR 0113)", () => {
      const starts = () =>
        createRunStart({ store, contracts: machine2(), guards: GUARDS, clock, ids });

      async function readyRun() {
        await setting("dry_run", false);
        const nodeId = await item(await project(), "ready_for_dev");
        const result = await runs.dispatch(request(nodeId), credential());
        if (!result.admitted) throw new Error(result.reason);
        return { nodeId, run: result.run };
      }

      afterEach(() => setting("dry_run", true));

      it("writes the handle, the dispatch record and the move in one transaction", async () => {
        const { nodeId, run } = await readyRun();
        const handle = { runtime: "kubernetes", runId: run.id };
        const recorded = await starts().recordStart(run, handle);
        expect(recorded).toMatchObject({ recorded: true });
        expect(await store.getRunHandle(run.id)).toEqual(handle);
        expect((await store.getNode(nodeId))?.state).toBe("in_development");
        const [transition] = await store.listTransitions(nodeId);
        expect(transition).toMatchObject({
          mode: "applied",
          toState: "in_development",
        });
        if (!recorded.recorded) return;
        expect(transition?.evidenceIds).toContain(recorded.dispatchRecordId);
        // GitHub ingestion finds the node by the branch the dispatch record names (ADR 0113).
        expect(
          await store.listDispatches({
            repo: "didi-build/rehearsal",
            branch: `foreman/${nodeId}`,
          }),
        ).toContainEqual({
          nodeId,
          repo: "didi-build/rehearsal",
          branch: `foreman/${nodeId}`,
        });
      });

      it("writes none of it when the run has ended meanwhile", async () => {
        const { nodeId, run } = await readyRun();
        await runs.recordRunnerEnd(run.id, "cancelled");
        expect(await starts().recordStart(run, { runId: run.id })).toEqual({
          recorded: false,
          reason: "run_ended",
          failedGuards: [],
        });
        expect(await store.getRunHandle(run.id)).toBeNull();
        expect(await store.listEvidence({ nodeId })).toEqual([]);
        expect(await store.listTransitions(nodeId)).toEqual([]);
        expect((await store.getNode(nodeId))?.state).toBe("ready_for_dev");
      });
    });
  },
);

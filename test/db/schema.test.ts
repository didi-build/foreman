// Seam: database integration (docs/test-plan.md, ADR 0104). Applies db/migrations/ to an empty
// Postgres and checks the constraints the store relies on. Needs TEST_DATABASE_URL, a connection
// with the right to create databases; .github/workflows/db.yml provides one and sets
// FOREMAN_REQUIRE_DB=1 so the tests cannot be skipped there.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  EVAL_ROLES,
  parseModelEvalSettings,
  weekPlan,
} from "../../src/core/model-eval.ts";
import { runCostUsd } from "../../src/core/run-cost.ts";
import {
  chooseRoute,
  parseModelCatalog,
  runPriceOf,
  type EarlierRun,
} from "../../src/core/routing.ts";
import {
  CLOSE_ROUTES_OUTPUT_TOKEN_NEEDS,
  CLOSE_ROUTES_POLICY,
  DEEPINFRA_MODEL_CATALOG,
  DEEPINFRA_ROUTING_POLICY,
  DEEPSEEK_FLASH,
  DEEPSEEK_FLASH_ENTRY,
  CHAT_DEEPSEEK_ROUTING_POLICY,
  CHAT_SONNET_ROUTING_POLICY,
  DEEPSEEK_PRO,
  DEEPSEEK_PRO_MODEL_CATALOG,
  DEEPSEEK_PRO_ROUTING_POLICY,
  deepSeekFlashRunPrice,
  deepSeekProRunPrice,
  DESIGNER_MINIMAX_ROUTING_POLICY,
  FIRST_MODEL_CATALOG,
  FIRST_OUTPUT_TOKEN_NEEDS,
  FIRST_ROUTING_POLICY,
  KIMI,
  KIMI_ENTRY,
  kimiRunPrice,
  MINIMAX,
  MINIMAX_ENTRY,
  miniMaxRunPrice,
  NEMOTRON,
  NEMOTRON_ENTRY,
  NEMOTRON_MODEL_CATALOG,
  nemotronRunPrice,
  QA_VISUAL_OUTPUT_TOKEN_NEEDS,
  QA_VISUAL_ROUTING_POLICY,
  QWEN_CODER,
  qwenCoderRunPrice,
  SEEDED_MODEL_CATALOG,
  MINIMAX_MODEL_CATALOG,
  EVERY_JOB_MODEL_EVAL,
  MIMO,
  SEEDED_MODEL_EVAL,
  MIGRATED_MODEL_EVAL,
  NO_BASELINE_MODEL_EVAL,
  SEEDED_OUTPUT_TOKEN_NEEDS,
  SEEDED_ROUTING_POLICY,
  TRIAGE_STANDARD_ROUTING_POLICY,
  seededRunPrice,
  SONNET_CACHE_MODEL_CATALOG,
  QA_VISUAL_REMOVED_ROUTING_POLICY,
  TRIAGE_KIMI_ROUTING_POLICY,
  TRIAGE_SONNET_ROUTING_POLICY,
  WEEKLY_TEST_MODEL_CATALOG,
} from "../../src/core/routing-testing.ts";
import { readTrustedDocsHosts } from "../../src/core/docs-sites.ts";
import { readSharedModelKeys } from "../../src/core/model-keys.ts";
import type { AgentRole, Json } from "../../src/core/store.ts";
import {
  adminUrl,
  createTestDatabase,
  dbRequired,
  dropTestDatabase,
} from "./database.ts";

const dbName = `foreman_schema_test_${process.pid}`;
let testUrl = "";

interface Result {
  ok: boolean;
  out: string;
  err: string;
}

function psql(url: string, sql: string, role?: string): Result {
  const script = role ? `set role ${role};\n${sql}` : sql;
  const run = spawnSync(
    "psql",
    [url, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-1", "-f", "-"],
    { input: script, encoding: "utf8" },
  );
  return { ok: run.status === 0, out: run.stdout.trim(), err: run.stderr };
}

const sql = (text: string, role?: string): Result => psql(testUrl, text, role);

function expectRejected(result: Result, pattern: RegExp): void {
  expect(result.ok, `expected a rejection, got: ${result.out}`).toBe(false);
  expect(result.err).toMatch(pattern);
}

const ID = {
  project: "00000000-0000-4000-8000-000000000001",
  node: "00000000-0000-4000-8000-000000000002",
  node2: "00000000-0000-4000-8000-000000000003",
  run: "00000000-0000-4000-8000-000000000004",
  transition: "00000000-0000-4000-8000-000000000005",
  evidence: "00000000-0000-4000-8000-000000000006",
  decision: "00000000-0000-4000-8000-000000000007",
  decision2: "00000000-0000-4000-8000-000000000008",
  event: "00000000-0000-4000-8000-000000000009",
  record: "00000000-0000-4000-8000-00000000000a",
  outcome: "00000000-0000-4000-8000-00000000000b",
  scan: "00000000-0000-4000-8000-00000000000c",
  dailyCheck: "00000000-0000-4000-8000-0000000000ac",
  evalJob: "00000000-0000-4000-8000-00000000000d",
  evalResult: "00000000-0000-4000-8000-00000000000e",
  secretName: "00000000-0000-4000-8000-00000000000f",
};
const SHA = "a".repeat(40);
const AT = "'2026-10-29T00:00:00Z'";

/** The route columns every run carries (migration 0005), and a valid route for them. */
const ROUTE_COLUMNS =
  "task_type, provider, model_family, service_tier_requested, routing_policy_version, model_catalog_version";
const ROUTE_VALUES = "'qa:review', 'anthropic', 'claude', 'standard', 'p.1', 'c.1'";

const FIXTURES = `
insert into factory.projects (id, slug, name, repo, created_at)
  values ('${ID.project}', 'rehearsal', 'Rehearsal', 'didi-build/rehearsal', ${AT});
insert into factory.nodes (id, project_id, type, track, state, owner_role, title, state_since, created_at, updated_at)
  values ('${ID.node}', '${ID.project}', 'work_item', 'code', 'ready_for_dev', 'developer', 'Item', ${AT}, ${AT}, ${AT}),
         ('${ID.node2}', '${ID.project}', 'idea', null, 'submitted', 'council', 'Idea', ${AT}, ${AT}, ${AT});
insert into factory.spec_versions (version, content_hash, loaded_at) values ('${SHA}', 'h', ${AT});
insert into factory.transitions (id, node_id, from_state, to_state, trigger_kind, actor_kind, actor_id, guard_result, spec_version, mode, at)
  values ('${ID.transition}', '${ID.node}', 'triage', 'ready_for_dev', 'reconcile', 'runner', 'runner', '[]', '${SHA}', 'applied', ${AT});
insert into factory.runs (id, project_id, node_id, bot, runtime, model, head_sha, bot_version, started_at, budget,
    ${ROUTE_COLUMNS})
  values ('${ID.run}', '${ID.project}', '${ID.node}', 'qa', 'claude_code', 'model-a', '${SHA}', 'v1', ${AT}, '{}',
    ${ROUTE_VALUES});
insert into factory.evidence (id, node_id, run_id, kind, ref, commit_sha, recorded_by, recorded_at)
  values ('${ID.evidence}', '${ID.node}', null, 'ci_run', 'run/1', '${SHA}', 'runner', ${AT});
insert into factory.decisions (id, project_id, kind, text_verbatim, by_actor, recorded_at)
  values ('${ID.decision}', '${ID.project}', 'answer', 'yes', 'didi', ${AT}),
         ('${ID.decision2}', '${ID.project}', 'answer', 'no', 'didi', ${AT});
insert into factory.decision_events (id, decision_id, kind, by_decision_id, recorded_by, recorded_at)
  values ('${ID.event}', '${ID.decision}', 'superseded', '${ID.decision2}', 'runner', ${AT});
insert into factory.decision_point_records (id, project_id, decision_point, decider_id, input_hash, output, confidence, recorded_at)
  values ('${ID.record}', '${ID.project}', 'triage_track', 'rule-v1', '${"b".repeat(64)}', '{"track": "code"}', 0.9, ${AT});
insert into factory.decision_point_outcomes (id, record_id, outcome, recorded_by, recorded_at)
  values ('${ID.outcome}', '${ID.record}', '{"correct": true}', 'runner', ${AT});
insert into factory.github_deliveries (delivery_id, event_type, repository, received_at, outcome, reason)
  values ('delivery-1', 'pull_request', 'didi-build/rehearsal', ${AT}, 'ignored', 'fixture');
insert into factory.scans (id, project_id, commit_sha, outcome, summary, recorded_by, recorded_at)
  values ('${ID.scan}', '${ID.project}', '${SHA}', 'scanned', '{}', 'runner:scanner', ${AT});
insert into factory.daily_checks (id, made_at, moved_forward, waiting_for_didi, spent_usd, scans,
    scans_failed, scan_findings, scan_new_ideas)
  values ('${ID.dailyCheck}', ${AT}, 1, 0, 0.5, 1, 0, 0, 0);
insert into factory.model_eval_jobs (id, week_start, started_at, deadline_at, baseline, cap_usd,
    spent_before_usd, plan, recorded_by, ended_at, outcome, spent_usd)
  values ('${ID.evalJob}', '2026-10-25', ${AT}, '2026-10-29T12:00:00Z', false, 10, 0,
    '[{"model": "m"}]', 'runner:weekly-model-test', '2026-10-29T13:00:00Z', 'finished', 0.1);
insert into factory.model_eval_results (id, job_id, seq, case_id, case_version, role, model,
    provider, tier, baseline, outcome, reason, turns, tokens, cost_usd, minutes, facts,
    recorded_by, recorded_at)
  values ('${ID.evalResult}', '${ID.evalJob}', 1, 'qa-truncate-pass', 1, 'qa', 'm', 'deepinfra',
    'flex', false, 'correct', 'as_expected', 3, '{}', 0.1, 1.5,
    '{"verdict": "pass", "findingPaths": []}', 'runner:weekly-model-test', ${AT});
insert into factory.project_secret_names (id, project_id, name, set_at, windmill_run_id, recorded_by)
  values ('${ID.secretName}', '${ID.project}', 'MODEL_API_KEY', ${AT}, null,
    'runner:set-project-secret');
`;

const APPEND_ONLY = [
  "spec_versions",
  "transitions",
  "evidence",
  "decisions",
  "decision_events",
  "decision_point_records",
  "decision_point_outcomes",
  "settings_log",
  "github_deliveries",
  "scans",
  "daily_checks",
  "model_eval_results",
  "project_secret_names",
];

describe("database integration (test environment guard)", () => {
  it("has a database when the CI database job requires one", () => {
    expect(!dbRequired || Boolean(adminUrl)).toBe(true);
  });
});

describe.skipIf(!adminUrl)(
  "state store schema (database integration, ADR 0104)",
  () => {
    beforeAll(() => {
      testUrl = createTestDatabase(dbName);
      const dir = "db/migrations";
      for (const file of readdirSync(dir)
        .filter((f) => f.endsWith(".sql"))
        .sort()) {
        const applied = sql(readFileSync(join(dir, file), "utf8"));
        expect(applied.ok, `${file}: ${applied.err}`).toBe(true);
      }
      const fixtures = sql(FIXTURES, "factory_runner");
      expect(fixtures.ok, fixtures.err).toBe(true);
    });

    afterAll(() => dropTestDatabase(dbName));

    it("creates every table in the factory schema, with row level security on", () => {
      const tables = sql(
        "select string_agg(tablename, ',' order by tablename) from pg_tables where schemaname = 'factory' and not rowsecurity;",
      );
      expect(tables.ok, tables.err).toBe(true);
      expect(tables.out).toBe("");
      const count = sql("select count(*) from pg_tables where schemaname = 'factory';");
      // 0017 adds factory.scans (O-92), 0027 the weekly model test's two tables (O-156), and
      // 0030 the product secret names (O-163), 0046 the app's sessions (D-582), 0047 the daily
      // checks' numbers and 0048 the app's passkeys (ADR 0126), 0049 the app's four tables of
      // chats (ADR 0128) and 0051 the taps on "Build it" (ADR 0129)
      // and 0053 the summaries of code (D-602), 0055 the answers (ADR 0131), 0059 the closures
      // (ADR 0134), 0060 the early starts (ADR 0135), 0061 the days of DeepInfra's bill
      // (D-623), 0062 DigitalOcean's bill and the servers' use (D-649), 0066 the taps on
      // "Create project" and their parts (ADR 0139), and 0067 the projects' health (D-662).
      expect(Number(count.out)).toBe(40);
    });

    /** A time column each append-only table has, for an UPDATE that touches every row. */
    const timeColumn = (table: string): string =>
      ({
        spec_versions: "loaded_at",
        transitions: "at",
        daily_checks: "made_at",
        settings_log: "changed_at",
        github_deliveries: "received_at",
        project_secret_names: "set_at",
      })[table] ?? "recorded_at";

    it.each(APPEND_ONLY)(
      "never changes or removes a row in %s, even for the owner",
      (table) => {
        const column = timeColumn(table);
        expectRejected(
          sql(`update factory.${table} set ${column} = ${column};`),
          /append-only/,
        );
        expectRejected(sql(`delete from factory.${table};`), /append-only/);
        expectRejected(sql(`truncate factory.${table} cascade;`), /append-only/);
      },
    );

    it.each(APPEND_ONLY)(
      "rejects UPDATE, DELETE and TRUNCATE on %s for the runner role",
      (table) => {
        const column = timeColumn(table);
        expectRejected(
          sql(`update factory.${table} set ${column} = ${column};`, "factory_runner"),
          /permission denied|append-only/,
        );
        expectRejected(
          sql(`delete from factory.${table};`, "factory_runner"),
          /permission denied|append-only/,
        );
        expectRejected(
          sql(`truncate factory.${table};`, "factory_runner"),
          /permission denied|append-only/,
        );
      },
    );

    it("rejects an UPDATE of a transition with a real column change", () => {
      expectRejected(
        sql(
          `update factory.transitions set to_state = 'done' where id = '${ID.transition}';`,
          "factory_runner",
        ),
        /permission denied|append-only/,
      );
      expectRejected(
        sql(
          `update factory.transitions set to_state = 'done' where id = '${ID.transition}';`,
        ),
        /append-only/,
      );
    });

    it("gives no role DELETE on mutable tables", () => {
      expectRejected(
        sql(`delete from factory.nodes where id = '${ID.node2}';`, "factory_runner"),
        /permission denied/,
      );
      expectRejected(sql("delete from factory.settings;"), /append-only/);
    });

    it("logs every settings change", () => {
      const changed = sql(
        `update factory.settings set value = 'true', updated_by = 'didi', updated_at = ${AT} where key = 'kill_switch';
       select new_value::text || '|' || old_value::text || '|' || changed_by from factory.settings_log where key = 'kill_switch' order by id desc limit 1;`,
        "factory_runner",
      );
      expect(changed.ok, changed.err).toBe(true);
      expect(changed.out).toBe("true|false|didi");
    });

    it("seeds the loop interval from D-164 and the Windmill alert from D-167, with the Team plan's limit (D-369)", () => {
      const values = sql(
        "select string_agg(key || '=' || value::text, ',' order by key) from factory.settings where key in ('reconcile_interval_minutes', 'windmill_monthly_execution_limit', 'windmill_alert_percent');",
      );
      expect(values.out).toBe(
        "reconcile_interval_minutes=120,windmill_alert_percent=80,windmill_monthly_execution_limit=10000",
      );
      // 0022 changed 0001's seed, and the change is logged like any other.
      expect(
        sql(
          "select string_agg(coalesce(old_value::text, '-') || '>' || new_value::text || ' by ' || changed_by, ',' order by id) from factory.settings_log where key = 'windmill_monthly_execution_limit';",
        ).out,
      ).toBe("->1000 by migration,1000>10000 by migration");
    });

    it("moves only the seeded execution limit to the Team plan's, never one Didi set (migration 0022, D-369)", () => {
      const TEAM_PLAN = "db/migrations/0022_windmill_team_plan.sql";
      const limit = (): string =>
        sql(
          "select value::text from factory.settings where key = 'windmill_monthly_execution_limit';",
        ).out;
      const set = (value: string, by: string) =>
        sql(
          `update factory.settings set value = '${value}'::jsonb, updated_by = '${by}', updated_at = ${AT} where key = 'windmill_monthly_execution_limit';`,
        );
      try {
        expect(set("5000", "didi").ok).toBe(true);
        const kept = sql(readFileSync(TEAM_PLAN, "utf8"));
        expect(kept.ok, kept.err).toBe(true);
        expect(limit()).toBe("5000");
        expect(set("1000", "didi").ok).toBe(true);
        const moved = sql(readFileSync(TEAM_PLAN, "utf8"));
        expect(moved.ok, moved.err).toBe(true);
        expect(limit()).toBe("10000");
      } finally {
        expect(set("10000", "migration").ok).toBe(true);
      }
    });

    const ROUTING_KEYS =
      "'model_routing_policy', 'model_catalog', 'model_providers_approved', 'model_output_token_needs'";
    /** The four routing settings as the store holds them. */
    const settings = (): Record<string, Json> => {
      const read = sql(
        `select json_object_agg(key, value) from factory.settings where key in (${ROUTING_KEYS});`,
      );
      expect(read.ok, read.err).toBe(true);
      return JSON.parse(read.out) as Record<string, Json>;
    };
    /** The route the stored settings give, or `policy` in place of the stored policy. */
    const route = (role: AgentRole, taskType: string, policy?: Json) => {
      const s = settings();
      return chooseRoute({
        role,
        taskType,
        earlierRuns: [],
        settings: {
          policy: policy ?? s.model_routing_policy ?? null,
          catalog: s.model_catalog ?? null,
          providers: s.model_providers_approved ?? null,
          outputNeeds: s.model_output_token_needs ?? null,
        },
      });
    };
    /** Each migration change of a setting, as `old version>new version`, oldest first. */
    const versionsLogged = (key: string): string =>
      sql(
        `select string_agg((old_value ->> 'version') || '>' || (new_value ->> 'version'), ',' order by id) from factory.settings_log where key = '${key}' and changed_by = 'migration' and old_value is not null;`,
      ).out;
    /** Sets a routing setting by hand, as an operator would. */
    const setByHand = (key: string, value: Json) => {
      const done = sql(
        `update factory.settings set value = '${JSON.stringify(value)}'::jsonb, updated_by = 'didi', updated_at = ${AT} where key = '${key}';`,
      );
      expect(done.ok, done.err).toBe(true);
    };

    describe("the close runs' routes (migration 0019, D-318, D-324)", () => {
      const CLOSE_ROUTES = "db/migrations/0019_close_routes.sql";
      const logged = (): string =>
        sql(
          "select count(*) from factory.settings_log where key in ('model_routing_policy', 'model_output_token_needs');",
        ).out;

      it("gives both close task types their role's own route, logged, under a new policy version", () => {
        // The policy as 0019 wrote it, from its log row. 0024 has since moved the roles' own task
        // types to DeepInfra (D-421) and left the close task types as 0019 made them.
        const written = sql(
          "select new_value from factory.settings_log where key = 'model_routing_policy' and changed_by = 'migration' and new_value ->> 'version' = '2026-11-04.1';",
        );
        expect(written.ok, written.err).toBe(true);
        const policy0019 = JSON.parse(written.out) as Json;
        for (const [role, closeType, own] of [
          ["developer", "developer:close", "developer:code"],
          ["designer", "designer:close", "designer"],
        ] as const) {
          const close = route(role, closeType, policy0019);
          const theirs = route(role, own, policy0019);
          if (!close.routed || !theirs.routed) throw new Error("no route");
          expect(close.route).toEqual({ ...theirs.route, taskType: closeType });
          expect(close.route.policyVersion).toBe("2026-11-04.1");
          // Today's policy routes the close task type the same way.
          const today = route(role, closeType);
          if (!today.routed) throw new Error("no route");
          expect(today.route).toEqual({
            ...close.route,
            policyVersion: SEEDED_ROUTING_POLICY.version,
          });
        }
        // The output needs as 0019 wrote them, from its log row: the first migration change of
        // the row, which 0005 inserted.
        const needs = sql(
          "select json_build_object('old', old_value, 'new', new_value) from factory.settings_log where key = 'model_output_token_needs' and changed_by = 'migration' and old_value is not null order by id limit 1;",
        );
        expect(needs.ok, needs.err).toBe(true);
        expect(JSON.parse(needs.out)).toEqual({
          old: FIRST_OUTPUT_TOKEN_NEEDS,
          new: CLOSE_ROUTES_OUTPUT_TOKEN_NEEDS,
        });
        // 0038 has since added QA's visual comparison to both settings (D-525), 0039 moved the
        // Designer (D-527), 0040 Triage (D-531), 0041 removed what 0038 added (D-551) and 0045
        // moved Triage to Standard (D-566); each left the close task types as 0019 made them.
        const s = settings();
        expect(s.model_routing_policy).toEqual(SEEDED_ROUTING_POLICY);
        expect(s.model_output_token_needs).toEqual(SEEDED_OUTPUT_TOKEN_NEEDS);
        // 0019's change, then 0024's, then 0026's, then 0029's, then 0038's, then 0039's, then
        // 0040's, then 0041's, then 0045's, then 0050's, then 0054's, then 0068's.
        expect(versionsLogged("model_routing_policy")).toBe(
          "2026-10-31.1>2026-11-04.1,2026-11-04.1>2026-11-18.1,2026-11-18.1>2026-11-18.2,2026-11-18.2>2026-11-21.1,2026-11-21.1>2026-12-05.1,2026-12-05.1>2026-12-06.1,2026-12-06.1>2026-12-07.1,2026-12-07.1>2026-12-10.1,2026-12-10.1>2026-12-15.1,2026-12-15.1>2026-12-22.1,2026-12-22.1>2026-12-28.1,2026-12-28.1>2026-12-31.1",
        );
      });

      it("changes nothing when it runs again", () => {
        const before = settings();
        const count = logged();
        const again = sql(readFileSync(CLOSE_ROUTES, "utf8"));
        expect(again.ok, again.err).toBe(true);
        expect(settings()).toEqual(before);
        expect(logged()).toBe(count);
      });

      it("never replaces an entry an operator set, and adds only what is missing", () => {
        const before = settings();
        const own = {
          candidates: [
            { provider: "anthropic", model: "claude-opus-5-5", tier: "standard" },
          ],
          onCapacity: "wait",
        };
        const changed = sql(
          `update factory.settings
             set value = jsonb_set(value #- '{taskTypes,designer:close}', '{taskTypes,developer:close}', '${JSON.stringify(own)}'::jsonb)
                         || '{"version": "operator.1"}'::jsonb,
                 updated_by = 'didi', updated_at = ${AT}
             where key = 'model_routing_policy';
           update factory.settings set value = value || '{"developer:close": 8000}'::jsonb,
                 updated_by = 'didi', updated_at = ${AT}
             where key = 'model_output_token_needs';`,
        );
        expect(changed.ok, changed.err).toBe(true);
        const migrated = sql(readFileSync(CLOSE_ROUTES, "utf8"));
        expect(migrated.ok, migrated.err).toBe(true);
        const policy = settings().model_routing_policy as {
          version: string;
          taskTypes: Record<string, Json>;
        };
        expect(policy.taskTypes["developer:close"]).toEqual(own);
        expect(policy.taskTypes["designer:close"]).toEqual(policy.taskTypes.designer);
        expect(policy.version).toBe("operator.1+d324");
        expect(settings().model_output_token_needs).toMatchObject({
          "developer:close": 8000,
          "designer:close": 16000,
        });
        // Back to the migrated values for the rest of the file.
        const restored = sql(
          `update factory.settings set value = '${JSON.stringify(before.model_routing_policy)}'::jsonb where key = 'model_routing_policy';
           update factory.settings set value = '${JSON.stringify(before.model_output_token_needs)}'::jsonb where key = 'model_output_token_needs';`,
        );
        expect(restored.ok, restored.err).toBe(true);
      });
    });

    describe("the Developer and the Designer on Qwen3 Coder at DeepInfra Flex (migration 0024, D-421)", () => {
      const MOVE = "db/migrations/0024_developer_designer_deepinfra.sql";
      const logged = (): string =>
        sql(
          "select count(*) from factory.settings_log where key in ('model_routing_policy', 'model_catalog');",
        ).out;
      /** Runs the migration again; returns what psql printed on stderr (the NOTICEs). */
      const migrate = (): string => {
        const again = sql(readFileSync(MOVE, "utf8"));
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };
      type Policy = { version: string; taskTypes: Record<string, Json> };
      type Catalog = { version: string; models: Record<string, Record<string, Json>> };
      const MOVED = ["developer:code", "developer:infra", "designer"] as const;

      it("routes the three task types to Qwen3 Coder at Flex, priced at Flex, logged under new versions", () => {
        // The policy as 0024 wrote it, from its log row: 0039 has since moved the Designer to
        // MiniMax M3 (D-527), so the Designer is read under it.
        const by0024Policy = JSON.parse(
          sql(
            "select new_value from factory.settings_log where key = 'model_routing_policy' and changed_by = 'migration' and new_value ->> 'version' = '2026-11-18.1' order by id limit 1;",
          ).out,
        ) as Json;
        for (const [role, taskType, policy] of [
          ["developer", "developer:code", undefined],
          ["developer", "developer:infra", undefined],
          ["designer", "designer", by0024Policy],
        ] as const) {
          const choice = route(role, taskType, policy);
          if (!choice.routed) throw new Error(JSON.stringify(choice.noRoute));
          expect(choice.route).toEqual({
            taskType,
            provider: "deepinfra",
            model: QWEN_CODER,
            family: "qwen",
            tier: "flex",
            failFast: false,
            onCapacity: "wait",
            // 0026 has since moved QA, the Council and Triage (D-425), 0029 moved Triage back and
            // set QA independence to family (D-451, D-452), 0038 routed QA's visual comparison
            // (D-525), 0039 moved the Designer (D-527), 0040 Triage (D-531) and 0041 removed the
            // visual route (D-551), each with the policy's version.
            policyVersion:
              policy === undefined ? SEEDED_ROUTING_POLICY.version : "2026-11-18.1",
            // 0025 has since changed Sonnet's cache read price (O-150), 0026 added DeepSeek V4
            // Pro (D-425), 0027 the weekly test's two models (D-429), 0038 Nemotron (D-525) and
            // 0039 MiniMax M3 (D-527), each with the catalog's version.
            catalogVersion: SEEDED_MODEL_CATALOG.version,
            price: qwenCoderRunPrice(),
          });
          // A million of each token served at Flex: 0.24 + 0.08 + 0.24 (a cache write at the
          // input rate, as DeepInfra lists no cache-write price) + 0.80.
          const million = {
            uncachedInput: 1_000_000,
            cachedInput: 1_000_000,
            cacheWriteInput: 1_000_000,
            output: 1_000_000,
          };
          expect(runCostUsd(choice.route.price, million, "flex")).toBe(1.36);
        }
        // The policy and catalog as 0024 wrote them, from their log rows. 0026 has since moved QA,
        // the Council and Triage to DeepInfra (D-425).
        const written = sql(
          "select json_build_object('policy', (select new_value from factory.settings_log where key = 'model_routing_policy' and changed_by = 'migration' and new_value ->> 'version' = '2026-11-18.1' order by id limit 1), 'catalog', (select new_value from factory.settings_log where key = 'model_catalog' and changed_by = 'migration' and new_value ->> 'version' = '2026-11-18.1' order by id limit 1));",
        );
        expect(written.ok, written.err).toBe(true);
        const by0024 = JSON.parse(written.out) as { policy: Policy; catalog: Catalog };
        expect(by0024.policy).toEqual(DEEPINFRA_ROUTING_POLICY);
        expect(by0024.catalog).toEqual(DEEPINFRA_MODEL_CATALOG);
        // The close runs never call the model (D-324); QA, the Council and Triage stayed on
        // Anthropic until the Messages API image could reach DeepInfra (D-342, D-400).
        for (const taskType of [
          "developer:close",
          "designer:close",
          "qa:review",
          "council",
          "triage",
        ] as const) {
          expect(by0024.policy.taskTypes[taskType]).toEqual(
            CLOSE_ROUTES_POLICY.taskTypes[taskType],
          );
        }
        const s = settings();
        expect(s.model_routing_policy).toEqual(SEEDED_ROUTING_POLICY);
        expect(s.model_catalog).toEqual(SEEDED_MODEL_CATALOG);
        // Unchanged by 0024: 16000 for each task type, below the model's cap of 16,384. 0038
        // has since added QA's visual comparison's need (D-525) and 0041 removed it (D-551), and 0050 added the app's chat (D-595).
        expect(s.model_output_token_needs).toEqual(SEEDED_OUTPUT_TOKEN_NEEDS);
        // 0024's change, then 0025's, then 0026's, then 0027's, then 0038's, then 0039's, then
        // 0071's.
        expect(versionsLogged("model_catalog")).toBe(
          "2026-10-31.1>2026-11-18.1,2026-11-18.1>2026-11-18.2,2026-11-18.2>2026-11-18.3,2026-11-18.3>2026-11-19.1,2026-11-19.1>2026-12-05.1,2026-12-05.1>2026-12-06.1,2026-12-06.1>2026-12-31.1",
        );
      });

      it("changes nothing when it runs again, and names the Designer's entry, which 0039 has since moved", () => {
        const before = settings();
        const count = logged();
        const notices = migrate();
        // The Designer is no longer on the entry 0005 seeded nor on 0024's own (D-527).
        expect(notices).toContain("model_routing_policy.taskTypes.designer");
        expect(notices).not.toContain("developer:code");
        expect(notices).not.toContain("developer:infra");
        expect(settings()).toEqual(before);
        expect(logged()).toBe(count);
      });

      it("moves only the entries 0005 seeded, names the others, and keeps an operator's catalog entry", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const catalog = before.model_catalog as Catalog;
        const own = {
          candidates: [
            { provider: "anthropic", model: "claude-opus-5-5", tier: "standard" },
          ],
          onCapacity: "wait",
        };
        // developer:code is back to the entry 0005 seeded, designer is the operator's own, and
        // developer:infra was removed.
        const kept = Object.fromEntries(
          Object.entries(policy.taskTypes).filter(([t]) => t !== "developer:infra"),
        );
        const byHand = {
          ...policy,
          version: "operator.1",
          taskTypes: {
            ...kept,
            "developer:code": FIRST_ROUTING_POLICY.taskTypes["developer:code"],
            designer: own,
          },
        };
        const qwen = catalog.models[QWEN_CODER] ?? {};
        const ownCatalog = {
          version: "operator.cat",
          models: {
            ...catalog.models,
            [QWEN_CODER]: {
              ...qwen,
              pricePerMTok: {
                standard: { input: 0.5, cachedInput: 0.2, output: 2 },
                flex: { input: 0.4, cachedInput: 0.16, output: 1.6 },
              },
            },
          },
        };
        try {
          setByHand("model_routing_policy", byHand);
          setByHand("model_catalog", ownCatalog);
          const notices = migrate();
          expect(settings().model_catalog).toEqual(ownCatalog);
          expect(settings().model_routing_policy).toEqual({
            ...byHand,
            version: "operator.1+d421",
            taskTypes: {
              ...byHand.taskTypes,
              "developer:code": SEEDED_ROUTING_POLICY.taskTypes["developer:code"],
            },
          });
          expect(notices).toContain("model_routing_policy.taskTypes.developer:infra");
          expect(notices).toContain("model_routing_policy.taskTypes.designer");
          expect(notices).not.toContain("developer:code");
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", before.model_catalog ?? null);
        }
      });

      it("moves no task type while the catalog does not list the model under DeepInfra", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const catalog = before.model_catalog as Catalog;
        const seeded = Object.fromEntries(
          MOVED.map((t) => [t, FIRST_ROUTING_POLICY.taskTypes[t]]),
        );
        const onSeeded = { ...policy, taskTypes: { ...policy.taskTypes, ...seeded } };
        const elsewhere = {
          ...catalog,
          models: {
            ...catalog.models,
            [QWEN_CODER]: { ...(catalog.models[QWEN_CODER] ?? {}), provider: "other" },
          },
        };
        try {
          setByHand("model_routing_policy", onSeeded);
          setByHand("model_catalog", elsewhere);
          expect(migrate()).toContain("0024 moved no task type");
          expect(settings().model_routing_policy).toEqual(onSeeded);
          expect(settings().model_catalog).toEqual(elsewhere);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", before.model_catalog ?? null);
        }
      });
    });

    describe("Claude Sonnet 5.5's cache read price at 0.10 (migration 0025, O-150)", () => {
      const PRICE = "db/migrations/0025_sonnet_cache_read_price.sql";
      const SONNET = "claude-sonnet-5-5";
      const logged = (): string =>
        sql("select count(*) from factory.settings_log where key = 'model_catalog';")
          .out;
      const setCatalog = (value: Json) => {
        const done = sql(
          `update factory.settings set value = '${JSON.stringify(value)}'::jsonb, updated_by = 'didi', updated_at = ${AT} where key = 'model_catalog';`,
        );
        expect(done.ok, done.err).toBe(true);
      };
      const migrate = (): string => {
        const again = sql(readFileSync(PRICE, "utf8"));
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };
      type Catalog = { version: string; models: Record<string, Record<string, Json>> };
      /** The catalog with Sonnet's cache read price set to `cachedInput`, under `version`. */
      const withSonnetCache = (
        catalog: Catalog,
        cachedInput: number,
        version: string,
      ) => {
        const sonnet = catalog.models[SONNET] ?? {};
        const prices = sonnet.pricePerMTok as { standard: Record<string, number> };
        return {
          ...catalog,
          version,
          models: {
            ...catalog.models,
            [SONNET]: {
              ...sonnet,
              pricePerMTok: { standard: { ...prices.standard, cachedInput } },
            },
          },
        };
      };

      it("sets the price where 0005 seeded 0.2, changes nothing else but the version, and is logged", () => {
        const written = sql(
          "select json_build_object('old', old_value, 'new', new_value) from factory.settings_log where key = 'model_catalog' and changed_by = 'migration' and new_value ->> 'version' = '2026-11-18.2';",
        );
        expect(written.ok, written.err).toBe(true);
        const change = JSON.parse(written.out) as { old: Catalog; new: Catalog };
        expect(change.old).toEqual(DEEPINFRA_MODEL_CATALOG);
        expect(change.new).toEqual(withSonnetCache(change.old, 0.1, "2026-11-18.2"));
        expect(change.new).toEqual(SONNET_CACHE_MODEL_CATALOG);
        // 0026 has since added DeepSeek V4 Pro (D-425) and left Sonnet's entry as 0025 set it.
        expect((settings().model_catalog as Catalog).models[SONNET]).toEqual(
          SONNET_CACHE_MODEL_CATALOG.models[SONNET],
        );
        // Opus 5.5 keeps its list price (docs/costs.md section 2): 4, 0.20 cached, 20.
        expect(SEEDED_MODEL_CATALOG.models["claude-opus-5-5"]).toEqual(
          FIRST_MODEL_CATALOG.models["claude-opus-5-5"],
        );
        // A close run is still routed to Sonnet, at the new price. The Council was too until 0026
        // moved it to DeepSeek V4 Pro (D-425).
        const close = route("developer", "developer:close");
        if (!close.routed) throw new Error(JSON.stringify(close.noRoute));
        expect(close.route).toMatchObject({
          model: SONNET,
          catalogVersion: SEEDED_MODEL_CATALOG.version,
          price: seededRunPrice(SONNET),
        });
        expect(close.route.price.pricePerMTok.standard?.cachedInput).toBe(0.1);
      });

      it("changes nothing when it runs again", () => {
        const before = settings();
        const count = logged();
        expect(migrate()).not.toContain("NOTICE");
        expect(settings()).toEqual(before);
        expect(logged()).toBe(count);
      });

      it("keeps an operator's own price with a NOTICE, and names its own version", () => {
        const before = settings().model_catalog as Catalog;
        try {
          const own = withSonnetCache(before, 0.15, "operator.cat");
          setCatalog(own);
          const notices = migrate();
          expect(notices).toContain("NOTICE");
          expect(notices).toContain("claude-sonnet-5-5");
          expect(settings().model_catalog).toEqual(own);
          // An operator's catalog that still has the seeded 0.2 is moved, its version marked.
          setCatalog(withSonnetCache(before, 0.2, "operator.cat"));
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_catalog).toEqual(
            withSonnetCache(before, 0.1, "operator.cat+o150"),
          );
        } finally {
          setCatalog(before);
        }
      });

      it("names a catalog with no Sonnet entry and changes nothing", () => {
        const before = settings().model_catalog as Catalog;
        const withoutSonnet = {
          ...before,
          models: Object.fromEntries(
            Object.entries(before.models).filter(([model]) => model !== SONNET),
          ),
        };
        try {
          setCatalog(withoutSonnet);
          expect(migrate()).toContain("NOTICE");
          expect(settings().model_catalog).toEqual(withoutSonnet);
        } finally {
          setCatalog(before);
        }
      });
    });

    describe("QA, the Council and Triage on DeepSeek V4 Pro at DeepInfra Flex (migration 0026, D-425, O-153)", () => {
      const MOVE = "db/migrations/0026_qa_council_triage_deepinfra.sql";
      const logged = (): string =>
        sql(
          "select count(*) from factory.settings_log where key in ('model_routing_policy', 'model_catalog');",
        ).out;
      /** Runs the migration again; returns what psql printed on stderr (the NOTICEs). */
      const migrate = (): string => {
        const again = sql(readFileSync(MOVE, "utf8"));
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };
      /**
       * The migration's change of `key`, from its log row: the value before and after. The first
       * row that wrote `version` is the migration's own; a test that later restores a value can
       * log the same version again.
       */
      const change = (key: string, version: string) => {
        const written = sql(
          `select json_build_object('old', old_value, 'new', new_value) from factory.settings_log where key = '${key}' and changed_by = 'migration' and new_value ->> 'version' = '${version}' order by id limit 1;`,
        );
        expect(written.ok, written.err).toBe(true);
        return JSON.parse(written.out) as { old: Json; new: Json };
      };
      type Policy = {
        version: string;
        qaIndependence: string;
        taskTypes: Record<string, Json>;
      };
      type Catalog = { version: string; models: Record<string, Record<string, Json>> };
      const MOVED = ["qa:review", "council", "triage"] as const;

      it("routes the three task types to DeepSeek V4 Pro at Flex, priced at Flex, logged under new versions", () => {
        // The policy as 0026 wrote it, from its log row. 0029 has since moved Triage back to Claude
        // Sonnet 5.5 and set QA independence to family (D-451, D-452).
        const by0026 = change("model_routing_policy", "2026-11-18.2").new as Policy;
        for (const [role, taskType] of [
          ["qa", "qa:review"],
          ["council", "council"],
          ["triage", "triage"],
        ] as const) {
          const choice = route(role, taskType, by0026);
          if (!choice.routed) throw new Error(JSON.stringify(choice.noRoute));
          expect(choice.route).toEqual({
            taskType,
            provider: "deepinfra",
            model: DEEPSEEK_PRO,
            family: "deepseek",
            tier: "flex",
            failFast: false,
            onCapacity: "wait",
            policyVersion: "2026-11-18.2",
            catalogVersion: SEEDED_MODEL_CATALOG.version,
            price: deepSeekProRunPrice(),
          });
          // A million of each token served at Flex: 1.04 + 0.08 + 1.04 (a cache write at the
          // input rate, as DeepInfra lists no cache-write price) + 2.08.
          const million = {
            uncachedInput: 1_000_000,
            cachedInput: 1_000_000,
            cacheWriteInput: 1_000_000,
            output: 1_000_000,
          };
          expect(runCostUsd(choice.route.price, million, "flex")).toBe(4.24);
        }
        // Every other entry is as 0024 left it: the Developer and the Designer on Qwen3 Coder, the
        // close task types on Anthropic. The visual task types still had no route, and QA
        // independence was still by model id (D-209).
        for (const [taskType, entry] of Object.entries(
          DEEPINFRA_ROUTING_POLICY.taskTypes,
        )) {
          if (!(MOVED as readonly string[]).includes(taskType)) {
            expect(by0026.taskTypes[taskType]).toEqual(entry);
          }
        }
        expect(by0026.taskTypes["qa:visual"]).toBeUndefined();
        expect(by0026.taskTypes["council:visual"]).toBeUndefined();
        expect(by0026.qaIndependence).toBe("model_id");
        const s = settings();
        // 0068 has since moved QA's review and the Council on (D-666). 0038 has since routed QA's
        // visual comparison (D-525), and 0041 removed that route (D-551).
        expect(s.model_routing_policy).toEqual(SEEDED_ROUTING_POLICY);
        expect(s.model_catalog).toEqual(SEEDED_MODEL_CATALOG);
        // Unchanged by 0026: 16000 for each task type, below the model's cap of 16,384. 0038
        // has since added QA's visual comparison's need (D-525) and 0041 removed it (D-551), and 0050 added the app's chat (D-595).
        expect(s.model_output_token_needs).toEqual(SEEDED_OUTPUT_TOKEN_NEEDS);
        // Both changes logged, each from the value the migration before left.
        expect(change("model_routing_policy", "2026-11-18.2")).toEqual({
          old: DEEPINFRA_ROUTING_POLICY,
          new: DEEPSEEK_PRO_ROUTING_POLICY,
        });
        expect(change("model_catalog", "2026-11-18.3")).toEqual({
          old: SONNET_CACHE_MODEL_CATALOG,
          new: DEEPSEEK_PRO_MODEL_CATALOG,
        });
      });

      it("routes QA after a Qwen3 Coder Developer run to a DeepSeek model (V4.1 Flash since 0068): another model id and family", () => {
        const s = settings();
        const choice = chooseRoute({
          role: "qa",
          taskType: "qa:review",
          earlierRuns: [{ bot: "developer", model: QWEN_CODER, modelFamily: "qwen" }],
          settings: {
            policy: s.model_routing_policy ?? null,
            catalog: s.model_catalog ?? null,
            providers: s.model_providers_approved ?? null,
            outputNeeds: s.model_output_token_needs ?? null,
          },
        });
        if (!choice.routed) throw new Error(JSON.stringify(choice.noRoute));
        expect(choice.route).toMatchObject({
          model: DEEPSEEK_FLASH,
          family: "deepseek",
        });
      });

      /**
       * 0029 has since moved Triage back to the entry 0005 seeded (D-451), which this migration's
       * guard matches, so run on today's policy it would move Triage again. Each migration runs
       * once (ADR 0104), so a test that runs it again where that matters starts from the policy it
       * left.
       */
      const policyAsLeft = () =>
        setByHand("model_routing_policy", DEEPSEEK_PRO_ROUTING_POLICY);

      it("changes nothing when it runs again", () => {
        const before = settings();
        try {
          policyAsLeft();
          const left = settings();
          const count = logged();
          expect(migrate()).not.toContain("NOTICE");
          expect(settings()).toEqual(left);
          expect(logged()).toBe(count);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
        }
      });

      it("moves only the entries 0005 seeded, names the others, and keeps an operator's catalog entry", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const catalog = before.model_catalog as Catalog;
        const own = {
          candidates: [
            { provider: "anthropic", model: "claude-opus-5-5", tier: "standard" },
          ],
          onCapacity: "wait",
        };
        // qa:review is back to the entry 0005 seeded, council is the operator's own, and triage
        // was removed.
        const kept = Object.fromEntries(
          Object.entries(policy.taskTypes).filter(([t]) => t !== "triage"),
        );
        const byHand = {
          ...policy,
          version: "operator.1",
          taskTypes: {
            ...kept,
            "qa:review": FIRST_ROUTING_POLICY.taskTypes["qa:review"],
            council: own,
          },
        };
        const deepseek = catalog.models[DEEPSEEK_PRO] ?? {};
        const ownCatalog = {
          version: "operator.cat",
          models: {
            ...catalog.models,
            [DEEPSEEK_PRO]: {
              ...deepseek,
              pricePerMTok: {
                standard: { input: 2, cachedInput: 0.2, output: 4 },
                flex: { input: 1.6, cachedInput: 0.16, output: 3.2 },
              },
            },
          },
        };
        try {
          setByHand("model_routing_policy", byHand);
          setByHand("model_catalog", ownCatalog);
          const notices = migrate();
          expect(settings().model_catalog).toEqual(ownCatalog);
          expect(settings().model_routing_policy).toEqual({
            ...byHand,
            version: "operator.1+d425",
            taskTypes: {
              ...byHand.taskTypes,
              "qa:review": DEEPSEEK_PRO_ROUTING_POLICY.taskTypes["qa:review"],
            },
          });
          expect(notices).toContain("model_routing_policy.taskTypes.council");
          expect(notices).toContain("model_routing_policy.taskTypes.triage");
          expect(notices).not.toContain("qa:review");
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", before.model_catalog ?? null);
        }
      });

      it("adds the entry to a catalog without it under the catalog's own version, marked", () => {
        const before = settings();
        const catalog = before.model_catalog as Catalog;
        const withoutDeepSeek = {
          version: "operator.cat",
          models: Object.fromEntries(
            Object.entries(catalog.models).filter(([model]) => model !== DEEPSEEK_PRO),
          ),
        };
        try {
          policyAsLeft();
          setByHand("model_catalog", withoutDeepSeek);
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_catalog).toEqual({
            version: "operator.cat+d425",
            models: {
              ...withoutDeepSeek.models,
              [DEEPSEEK_PRO]: catalog.models[DEEPSEEK_PRO],
            },
          });
          // The policy already routes the three task types there, so it is left as it is.
          expect(settings().model_routing_policy).toEqual(DEEPSEEK_PRO_ROUTING_POLICY);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", before.model_catalog ?? null);
        }
      });

      it("moves no task type while the catalog does not list the model under DeepInfra", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const catalog = before.model_catalog as Catalog;
        const seeded = Object.fromEntries(
          MOVED.map((t) => [t, FIRST_ROUTING_POLICY.taskTypes[t]]),
        );
        const onSeeded = { ...policy, taskTypes: { ...policy.taskTypes, ...seeded } };
        const elsewhere = {
          ...catalog,
          models: {
            ...catalog.models,
            [DEEPSEEK_PRO]: {
              ...(catalog.models[DEEPSEEK_PRO] ?? {}),
              provider: "other",
            },
          },
        };
        try {
          setByHand("model_routing_policy", onSeeded);
          setByHand("model_catalog", elsewhere);
          expect(migrate()).toContain("0026 moved no task type");
          expect(settings().model_routing_policy).toEqual(onSeeded);
          expect(settings().model_catalog).toEqual(elsewhere);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", before.model_catalog ?? null);
        }
      });
    });

    describe("the weekly model test's records, setting and models (migration 0027, D-429, D-430, D-433, O-156)", () => {
      const EVAL = "db/migrations/0027_model_eval.sql";
      const JOB = "00000000-0000-4000-8000-0000000000e1";
      /** Runs the setting and catalog part again (the tables are made once, by the first run). */
      const migrate = (): string => {
        const text = readFileSync(EVAL, "utf8");
        const rest = text.slice(
          text.indexOf("-- The setting and the catalog entries."),
        );
        expect(rest).toMatch(/^-- The setting/);
        const again = sql(rest);
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };
      const evalSetting = (): Json =>
        JSON.parse(
          sql("select value::text from factory.settings where key = 'model_eval';").out,
        ) as Json;
      const logged = (): string =>
        sql(
          "select count(*) from factory.settings_log where key in ('model_eval', 'model_catalog', 'model_routing_policy');",
        ).out;
      const insertJob = (id: string, week = "2026-11-22", end = "") =>
        sql(
          `insert into factory.model_eval_jobs (id, week_start, started_at, deadline_at, baseline,
             cap_usd, spent_before_usd, plan, recorded_by${end === "" ? "" : ", ended_at, outcome, reason"})
           values ('${id}', '${week}', '2026-11-22T07:17:00Z', '2026-11-22T20:00:00Z', true, 10, 0,
             '[{"model": "m"}]', 'runner:weekly-model-test'${end})`,
          "factory_runner",
        );
      const insertResult = (seq: number, fields: string, values: string) =>
        sql(
          `insert into factory.model_eval_results (id, job_id, seq, case_id, case_version, role,
             model, provider, tier, baseline, outcome, reason${fields}, turns, tokens, cost_usd,
             minutes, recorded_by, recorded_at)
           values (gen_random_uuid(), '${ID.evalJob}', ${seq}, 'qa-slugify-pass', 1, 'qa', 'm',
             'deepinfra', 'flex', false, ${values}, 2, '{}', 0.01, 1, 'runner', ${AT})`,
          "factory_runner",
        );

      it("lets the runner record a Job, end it once, and never change or delete anything else", () => {
        const made = insertJob(JOB);
        expect(made.ok, made.err).toBe(true);
        // One Job without an end at a time.
        expectRejected(
          insertJob("00000000-0000-4000-8000-0000000000e2"),
          /model_eval_jobs_one_open/,
        );
        expectRejected(
          sql(
            `update factory.model_eval_jobs set cap_usd = 20 where id = '${JOB}';`,
            "factory_runner",
          ),
          /permission denied/,
        );
        expectRejected(
          sql(
            `update factory.model_eval_jobs set ended_at = now(), outcome = 'finished' where id = '${JOB}';`,
            "factory_runner",
          ),
          /model_eval_jobs_check/,
        );
        const ended = sql(
          `update factory.model_eval_jobs set ended_at = '2026-11-23T07:17:00Z', outcome = 'finished', spent_usd = 0.31 where id = '${JOB}' and ended_at is null;`,
          "factory_runner",
        );
        expect(ended.ok, ended.err).toBe(true);
        expectRejected(
          sql(
            `delete from factory.model_eval_jobs where id = '${JOB}';`,
            "factory_runner",
          ),
          /permission denied|append-only/,
        );
        expectRejected(
          sql(`delete from factory.model_eval_jobs where id = '${JOB}';`),
          /append-only/,
        );
      });

      it("keeps a Job's week on a Sunday and a failed end's reason to the fixed codes", () => {
        expectRejected(
          insertJob("00000000-0000-4000-8000-0000000000e3", "2026-11-23"),
          /week_start/,
        );
        expectRejected(
          insertJob(
            "00000000-0000-4000-8000-0000000000e4",
            "2026-11-22",
            ", now(), 'failed', 'out_of_coffee'",
          ),
          /model_eval_jobs_reason_check/,
        );
        expectRejected(
          insertJob(
            "00000000-0000-4000-8000-0000000000e5",
            "2026-11-22",
            ", now(), 'failed', null",
          ),
          /model_eval_jobs_check/,
        );
        const failed = insertJob(
          "00000000-0000-4000-8000-0000000000e6",
          "2026-11-22",
          ", now(), 'failed', 'start_failed'",
        );
        expect(failed.ok, failed.err).toBe(true);
      });

      it("takes a result row only with facts for a usable answer, bounded, and a provider error only for one", () => {
        expectRejected(
          insertResult(2, "", "'correct', 'as_expected'"),
          /model_eval_results_check/,
        );
        expectRejected(
          insertResult(2, ", facts", "'error', 'max_turns', '{\"x\": 1}'"),
          /model_eval_results_check/,
        );
        expectRejected(
          insertResult(2, "", "'error', 'provider_error'"),
          /model_eval_results_check/,
        );
        expectRejected(
          insertResult(
            2,
            ", facts",
            `'wrong', 'wrong_verdict', '{"verdict": "pass", "findingPaths": ["${"a".repeat(2100)}"]}'`,
          ),
          /model_eval_results_facts_check/,
        );
        const ok = insertResult(
          2,
          ", provider_error",
          `'error', 'provider_error', '{"status": 429, "type": "rate_limit"}'`,
        );
        expect(ok.ok, ok.err).toBe(true);
        expectRejected(insertResult(2, "", "'skipped', 'cap_reached'"), /unique/);
      });

      it("takes a rejection only on a rejected discussion's row, as a fixed code (migration 0034, D-494)", () => {
        expectRejected(
          insertResult(3, ", rejection", "'unusable', 'answer_rejected', 'chair_view'"),
          /model_eval_results_rejection_reason/,
        );
        expectRejected(
          insertResult(
            3,
            ", rejection",
            "'unusable', 'discussion_rejected', 'Chair view'",
          ),
          /model_eval_results_rejection_check/,
        );
        const rejected = insertResult(
          3,
          ", rejection",
          "'unusable', 'discussion_rejected', 'unusable_view'",
        );
        expect(rejected.ok, rejected.err).toBe(true);
        // A row from a test image before D-494 gives none.
        const none = insertResult(4, "", "'unusable', 'discussion_rejected'");
        expect(none.ok, none.err).toBe(true);
      });

      it("records each result's case set, open or holdout, and open when none is given (migration 0043, D-554)", () => {
        const holdout = insertResult(
          5,
          ", case_set",
          "'skipped', 'cap_reached', 'holdout'",
        );
        expect(holdout.ok, holdout.err).toBe(true);
        expectRejected(
          insertResult(6, ", case_set", "'skipped', 'cap_reached', 'sealed'"),
          /model_eval_results_case_set_check/,
        );
        expect(
          sql(
            `select string_agg(case_set, ',' order by seq) from factory.model_eval_results where job_id = '${ID.evalJob}' and seq in (4, 5);`,
          ).out,
        ).toBe("open,holdout");
      });

      it("gives the state API's and the receiver's roles no access", () => {
        for (const role of ["factory_api", "factory_ingest"]) {
          for (const table of ["model_eval_jobs", "model_eval_results"]) {
            expectRejected(
              sql(`select count(*) from factory.${table};`, role),
              /permission denied/,
            );
          }
        }
      });

      it("seeds the setting: the weekly cap, D-429's models and baseline, and the weekly test's own key paths", () => {
        // 0027's own write, from its log row; 0042 has since added three passes a week (D-553).
        const seeded = sql(
          "select new_value::text from factory.settings_log where key = 'model_eval' and old_value is null order by id limit 1;",
        );
        expect(seeded.ok, seeded.err).toBe(true);
        expect(JSON.parse(seeded.out)).toEqual(SEEDED_MODEL_EVAL);
        // And 0071 every job's models (D-671), and 0073 took the baseline out (D-685).
        expect(evalSetting()).toEqual(NO_BASELINE_MODEL_EVAL);
        const problems: string[] = [];
        const read = parseModelEvalSettings(evalSetting(), problems);
        expect(problems).toEqual([]);
        expect(read?.capUsd).toBe(10);
        expect(read?.keyPaths).toEqual({ deepinfra: "eval/models/deepinfra" });
      });

      it("adds the two models to the catalog at the prices read on 2026-11-19, under a new version, and routes nothing to them", () => {
        // The catalog as 0027 wrote it, from its log row. The first row that wrote 2026-11-19.1
        // is 0027's own; a test that later restores the catalog can log the same version again.
        const written = sql(
          "select json_build_object('old', old_value, 'new', new_value) from factory.settings_log where key = 'model_catalog' and changed_by = 'migration' and new_value ->> 'version' = '2026-11-19.1' order by id limit 1;",
        );
        expect(written.ok, written.err).toBe(true);
        expect(JSON.parse(written.out)).toEqual({
          old: DEEPSEEK_PRO_MODEL_CATALOG,
          new: WEEKLY_TEST_MODEL_CATALOG,
        });
        expect(WEEKLY_TEST_MODEL_CATALOG.version).toBe("2026-11-19.1");
        // 0038 has since added Nemotron (D-525), under a new version, and left these two entries
        // as 0027 added them.
        const s = settings();
        const catalog = s.model_catalog as {
          version: string;
          models: Record<string, Json>;
        };
        expect(catalog.models[DEEPSEEK_FLASH]).toEqual(DEEPSEEK_FLASH_ENTRY);
        expect(catalog.models[KIMI]).toEqual(KIMI_ENTRY);
        expect(s.model_catalog).toEqual(SEEDED_MODEL_CATALOG);
        // The routing policy routed no task type to either model. 0040 has since routed Triage to
        // Kimi K2.6 (D-531) and 0068 QA's review and the Council to V4.1 Flash (D-666); no other
        // task type goes to either.
        expect(s.model_routing_policy).toEqual(SEEDED_ROUTING_POLICY);
        const {
          triage,
          council,
          "qa:review": qaReview,
          ...others
        } = (s.model_routing_policy as { taskTypes: Record<string, Json> }).taskTypes;
        expect(triage).toEqual(SEEDED_ROUTING_POLICY.taskTypes.triage);
        expect([qaReview, council]).toEqual([
          SEEDED_ROUTING_POLICY.taskTypes["qa:review"],
          SEEDED_ROUTING_POLICY.taskTypes.council,
        ]);
        expect(JSON.stringify(others)).not.toMatch(/Flash-1017|Kimi/);
        // Each prices a run at Flex from the catalog, as the weekly plan takes it.
        const problems: string[] = [];
        const parsed = parseModelCatalog(s.model_catalog, problems);
        expect(problems).toEqual([]);
        const million = {
          uncachedInput: 1_000_000,
          cachedInput: 1_000_000,
          cacheWriteInput: 0,
          output: 1_000_000,
        };
        const flash = parsed?.models[DEEPSEEK_FLASH];
        const kimi = parsed?.models[KIMI];
        if (!flash || !kimi) throw new Error("the catalog lacks a model");
        expect(runCostUsd(runPriceOf(flash), million, "flex")).toBe(0.6448);
        expect(runCostUsd(runPriceOf(kimi), million, "flex")).toBe(3.52);
      });

      it("changes nothing when it runs again", () => {
        const before = settings();
        const setting = evalSetting();
        const count = logged();
        expect(migrate()).not.toContain("NOTICE");
        expect(settings()).toEqual(before);
        expect(evalSetting()).toEqual(setting);
        expect(logged()).toBe(count);
      });

      it("keeps an operator's own setting and catalog entries, and marks another catalog version", () => {
        const before = settings();
        const catalog = before.model_catalog as {
          version: string;
          models: Record<string, Json>;
        };
        const ownSetting = { ...SEEDED_MODEL_EVAL, capUsd: 5 };
        const withoutFlash = {
          version: "operator.cat",
          models: Object.fromEntries(
            Object.entries(catalog.models).filter(([m]) => m !== DEEPSEEK_FLASH),
          ),
        };
        try {
          const set = sql(
            `update factory.settings set value = '${JSON.stringify(ownSetting)}'::jsonb, updated_by = 'didi', updated_at = ${AT} where key = 'model_eval';`,
          );
          expect(set.ok, set.err).toBe(true);
          setByHand("model_catalog", withoutFlash);
          migrate();
          expect(evalSetting()).toEqual(ownSetting);
          expect(settings().model_catalog).toEqual({
            version: "operator.cat+d429",
            models: { ...withoutFlash.models, [DEEPSEEK_FLASH]: DEEPSEEK_FLASH_ENTRY },
          });
          // Kimi was already there, the operator's own: it is left as it is.
          expect(
            (settings().model_catalog as { models: Record<string, Json> }).models[KIMI],
          ).toEqual(catalog.models[KIMI]);
        } finally {
          sql(
            `update factory.settings set value = '${JSON.stringify(NO_BASELINE_MODEL_EVAL)}'::jsonb, updated_by = 'migration', updated_at = ${AT} where key = 'model_eval';`,
          );
          setByHand("model_catalog", before.model_catalog ?? null);
        }
      });
    });

    describe("three passes a week for the weekly model test (migration 0042, D-553)", () => {
      const PASSES = "db/migrations/0042_model_eval_passes.sql";
      const evalSetting = (): Json =>
        JSON.parse(
          sql("select value::text from factory.settings where key = 'model_eval';").out,
        ) as Json;
      const setEval = (value: Json): void => {
        const set = sql(
          `update factory.settings set value = '${JSON.stringify(value)}'::jsonb, updated_by = 'didi', updated_at = ${AT} where key = 'model_eval';`,
        );
        expect(set.ok, set.err).toBe(true);
      };
      const migrate = (): string => {
        const again = sql(readFileSync(PASSES, "utf8"));
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };

      it("adds three passes to the seeded setting, which the runner reads", () => {
        const problems: string[] = [];
        expect(parseModelEvalSettings(evalSetting(), problems)?.passesPerWeek).toBe(3);
        expect(problems).toEqual([]);
      });

      it("changes nothing when it runs again, and keeps an operator's own number of passes", () => {
        try {
          expect(migrate()).not.toContain("NOTICE");
          expect(evalSetting()).toEqual(NO_BASELINE_MODEL_EVAL);
          setEval({ ...SEEDED_MODEL_EVAL, passesPerWeek: 2 });
          migrate();
          expect(evalSetting()).toEqual({ ...SEEDED_MODEL_EVAL, passesPerWeek: 2 });
          setEval(SEEDED_MODEL_EVAL);
          migrate();
          expect(evalSetting()).toEqual(MIGRATED_MODEL_EVAL);
        } finally {
          setEval(NO_BASELINE_MODEL_EVAL);
        }
      });
    });

    describe("every job's models in the weekly model test (migration 0071, D-671)", () => {
      const evalSetting = (): Json =>
        JSON.parse(
          sql("select value::text from factory.settings where key = 'model_eval';").out,
        ) as Json;
      const setEval = (value: Json): void => {
        const set = sql(
          `update factory.settings set value = '${JSON.stringify(value)}'::jsonb, updated_by = 'didi', updated_at = ${AT} where key = 'model_eval';`,
        );
        expect(set.ok, set.err).toBe(true);
      };
      const migrate = (): string => {
        const again = sql(
          readFileSync("db/migrations/0071_model_test_picks_models.sql", "utf8"),
        );
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };

      it("names them, each with a price at its service level", () => {
        const problems: string[] = [];
        const setting = parseModelEvalSettings(evalSetting(), problems);
        const catalog = parseModelCatalog(settings().model_catalog, problems);
        expect(problems).toEqual([]);
        if (!setting || !catalog) throw new Error("a setting cannot be read");
        expect(weekPlan(setting, catalog, true).leftOut).toEqual([]);
        expect(new Set(setting.weekly.flatMap(({ roles }) => roles))).toEqual(
          new Set(EVAL_ROLES),
        );
      });

      it("changes only the list when an operator changed the rest, and nothing when it runs again", () => {
        try {
          setEval({ ...MIGRATED_MODEL_EVAL, capUsd: 5 });
          expect(migrate()).not.toContain("NOTICE");
          const moved = { ...EVERY_JOB_MODEL_EVAL, capUsd: 5 };
          expect(evalSetting()).toEqual(moved);
          expect(migrate()).not.toContain("NOTICE");
          expect(evalSetting()).toEqual(moved);
        } finally {
          setEval(NO_BASELINE_MODEL_EVAL);
        }
      });

      it("keeps an operator's own list and catalog entry", () => {
        const before = settings().model_catalog as {
          version: string;
          models: Record<string, Json>;
        };
        const own = {
          ...MIGRATED_MODEL_EVAL,
          weekly: MIGRATED_MODEL_EVAL.weekly.slice(1),
        };
        const priced = {
          version: "operator.cat",
          models: { ...before.models, [MIMO]: { ...KIMI_ENTRY, family: "mimo" } },
        };
        try {
          setEval(own);
          setByHand("model_catalog", priced);
          expect(migrate()).toContain("0071 left model_eval.weekly as it is");
          expect(evalSetting()).toEqual(own);
          expect(settings().model_catalog).toEqual(priced);
        } finally {
          setEval(NO_BASELINE_MODEL_EVAL);
          setByHand("model_catalog", before);
        }
      });
    });

    describe("no Claude baseline in the weekly model test (migration 0073, D-685)", () => {
      const evalSetting = (): Json =>
        JSON.parse(
          sql("select value::text from factory.settings where key = 'model_eval';").out,
        ) as Json;
      const setEval = (value: Json): void => {
        const set = sql(
          `update factory.settings set value = '${JSON.stringify(value)}'::jsonb, updated_by = 'didi', updated_at = ${AT} where key = 'model_eval';`,
        );
        expect(set.ok, set.err).toBe(true);
      };
      const migrate = (): string => {
        const again = sql(
          readFileSync("db/migrations/0073_model_test_without_claude.sql", "utf8"),
        );
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };

      it("plans a month's first pass that needs only DeepInfra's key", () => {
        const problems: string[] = [];
        const setting = parseModelEvalSettings(evalSetting(), problems);
        const catalog = parseModelCatalog(settings().model_catalog, problems);
        expect(problems).toEqual([]);
        if (!setting || !catalog) throw new Error("a setting cannot be read");
        const { entries } = weekPlan(setting, catalog, true);
        expect(new Set(entries.map(({ provider }) => provider))).toEqual(
          new Set(["deepinfra"]),
        );
      });

      it("takes out only the baseline, changes nothing again, and keeps an operator's own", () => {
        const own = {
          ...EVERY_JOB_MODEL_EVAL,
          baseline: EVERY_JOB_MODEL_EVAL.baseline.slice(1),
        };
        try {
          setEval({ ...EVERY_JOB_MODEL_EVAL, capUsd: 5 });
          expect(migrate()).not.toContain("NOTICE");
          const moved = { ...NO_BASELINE_MODEL_EVAL, capUsd: 5 };
          expect(evalSetting()).toEqual(moved);
          expect(migrate()).not.toContain("NOTICE");
          expect(evalSetting()).toEqual(moved);
          setEval(own);
          expect(migrate()).toContain("0073 left model_eval.baseline as it is");
          expect(evalSetting()).toEqual(own);
        } finally {
          setEval(NO_BASELINE_MODEL_EVAL);
        }
      });
    });

    it("keeps a project's deploy target to cloudflare or cluster, cloudflare unless given (migration 0028, D-441, O-161)", () => {
      // The fixture's project is inserted without one.
      expect(
        sql(`select deploy_target from factory.projects where id = '${ID.project}';`)
          .out,
      ).toBe("cloudflare");
      const insert = (id: string, slug: string, target: string) =>
        sql(
          `insert into factory.projects (id, slug, name, repo, deploy_target, created_at)
             values ('${id}', '${slug}', 'Garden Notes', 'didi-build/${slug}', ${target}, ${AT});`,
          "factory_runner",
        );
      const made = insert(
        "00000000-0000-4000-8000-0000000000f1",
        "garden-notes",
        "'cluster'",
      );
      expect(made.ok, made.err).toBe(true);
      expectRejected(
        insert("00000000-0000-4000-8000-0000000000f2", "seed-swap", "'aws'"),
        /projects_deploy_target_check/,
      );
      expectRejected(
        insert("00000000-0000-4000-8000-0000000000f3", "seed-swap", "'Cloudflare'"),
        /projects_deploy_target_check/,
      );
      expectRejected(
        insert("00000000-0000-4000-8000-0000000000f4", "seed-swap", "null"),
        /null value in column "deploy_target"/,
      );
      // The state API reads it with the rest of the row; nobody gains a delete. Three rows: the
      // fixture's, Foreman's own (migration 0031) and the one just inserted.
      expect(
        sql(
          "select count(*) from factory.projects where deploy_target in ('cloudflare', 'cluster');",
          "factory_api",
        ).out,
      ).toBe("3");
      const removed = sql(
        "delete from factory.projects where slug = 'garden-notes';",
        "factory_runner",
      );
      expect(removed.ok).toBe(false);
      expect(sql("delete from factory.projects where slug = 'garden-notes';").ok).toBe(
        true,
      );
    });

    it("records whether a project has object storage, false unless given (migration 0044, ADR 0122)", () => {
      // The fixture's project, and Foreman's own row, are inserted without it.
      expect(
        sql(
          "select string_agg(slug || ':' || object_storage, ',' order by slug) from factory.projects;",
        ).out,
      ).toBe("foreman:false,rehearsal:false");
      const insert = (id: string, slug: string, value: string) =>
        sql(
          `insert into factory.projects (id, slug, name, repo, object_storage, created_at)
             values ('${id}', '${slug}', 'Garden Notes', 'didi-build/${slug}', ${value}, ${AT});`,
          "factory_runner",
        );
      const made = insert(
        "00000000-0000-4000-8000-0000000000e1",
        "garden-notes",
        "true",
      );
      expect(made.ok, made.err).toBe(true);
      expectRejected(
        insert("00000000-0000-4000-8000-0000000000e2", "garden-other", "null"),
        /null value in column "object_storage"/,
      );
      expect(
        sql(
          "select object_storage from factory.projects where slug = 'garden-notes';",
          "factory_api",
        ).out,
      ).toBe("t");
      expect(sql("delete from factory.projects where slug = 'garden-notes';").ok).toBe(
        true,
      );
    });

    describe("Foreman's own project row (migration 0031, D-441, D-449, O-166)", () => {
      const FOREMAN_ROW = "db/migrations/0031_foreman_project.sql";
      /** Runs the migration again; returns what psql printed on stderr (the NOTICEs). */
      const migrate = (): string => {
        const again = sql(readFileSync(FOREMAN_ROW, "utf8"));
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };
      const row = () =>
        sql(
          `select concat_ws(' ', slug, name, repo, coalesce(linear_project_id, '-'),
             coalesce(gallery_path_override, '-'), privileged_paths_extra::text,
             prod_requires_approval, coalesce(staging_url, '-'), deploy_target)
           from factory.projects where slug = 'foreman';`,
        ).out;
      const ROW = "foreman Foreman didi-build/foreman - - [] t - cluster";

      it("records Foreman's row on the cluster target with no staging, production behind Didi, and a random id", () => {
        expect(row()).toBe(ROW);
        expect(
          sql(
            "select id::text ~ '^[0-9a-f-]{36}$' and id <> '00000000-0000-0000-0000-000000000000' from factory.projects where slug = 'foreman';",
          ).out,
        ).toBe("t");
        // The runner reads it like any project; the state API too.
        expect(
          sql(
            "select deploy_target from factory.projects where slug = 'foreman';",
            "factory_runner",
          ).out,
        ).toBe("cluster");
        expect(
          sql(
            "select count(*) from factory.projects where repo = 'didi-build/foreman';",
            "factory_api",
          ).out,
        ).toBe("1");
      });

      it("changes nothing when run again, with no NOTICE", () => {
        const id = sql("select id from factory.projects where slug = 'foreman';").out;
        expect(migrate()).not.toContain("NOTICE");
        expect(row()).toBe(ROW);
        expect(sql("select id from factory.projects where slug = 'foreman';").out).toBe(
          id,
        );
        expect(
          sql("select count(*) from factory.projects where slug = 'foreman';").out,
        ).toBe("1");
      });

      it("never changes a row that differs, and names what differs in a NOTICE", () => {
        const change = sql(
          "update factory.projects set staging_url = 'https://foreman.example.test', deploy_target = 'cloudflare' where slug = 'foreman';",
        );
        expect(change.ok, change.err).toBe(true);
        try {
          const notices = migrate();
          expect(notices).toContain("NOTICE");
          expect(notices).toContain("staging_url, deploy_target");
          expect(row()).toBe(
            "foreman Foreman didi-build/foreman - - [] t https://foreman.example.test cloudflare",
          );
        } finally {
          sql(
            "update factory.projects set staging_url = null, deploy_target = 'cluster' where slug = 'foreman';",
          );
        }
        expect(row()).toBe(ROW);
      });

      it("records nothing, with a NOTICE, when another project already names Foreman's repository", () => {
        const kept = sql(
          "update factory.projects set slug = 'foreman-old' where slug = 'foreman';",
        );
        expect(kept.ok, kept.err).toBe(true);
        try {
          const notices = migrate();
          expect(notices).toContain("NOTICE");
          expect(notices).toContain("foreman-old");
          expect(
            sql("select count(*) from factory.projects where slug = 'foreman';").out,
          ).toBe("0");
        } finally {
          sql(
            "update factory.projects set slug = 'foreman' where slug = 'foreman-old';",
          );
        }
        expect(row()).toBe(ROW);
      });
    });

    describe("the product secret names (migration 0030, D-440, O-163)", () => {
      const insert = (
        id: string,
        name: string,
        run = "null",
        role = "factory_runner",
      ) =>
        sql(
          `insert into factory.project_secret_names (id, project_id, name, set_at, windmill_run_id,
             recorded_by)
           values ('${id}', '${ID.project}', ${name}, ${AT}, ${run}, 'runner:set-project-secret');`,
          role,
        );

      it("has no column that could hold a value: a project, a name, a time, a run and who recorded it", () => {
        expect(
          sql(
            "select string_agg(column_name || ':' || data_type, ',' order by ordinal_position) from information_schema.columns where table_schema = 'factory' and table_name = 'project_secret_names';",
          ).out,
        ).toBe(
          "id:uuid,project_id:uuid,name:text,set_at:timestamp with time zone,windmill_run_id:uuid,recorded_by:text",
        );
      });

      it("lets the runner record a name again and read them, and takes only the form's names", () => {
        const again = insert(
          "00000000-0000-4000-8000-0000000000a1",
          "'MODEL_API_KEY'",
          "'0192f0a0-1234-4abc-8def-0123456789ab'",
        );
        expect(again.ok, again.err).toBe(true);
        const longest = insert(
          "00000000-0000-4000-8000-0000000000a2",
          `'K${"E".repeat(63)}'`,
        );
        expect(longest.ok, longest.err).toBe(true);
        expect(
          sql(
            `select count(*) from factory.project_secret_names where project_id = '${ID.project}' and name = 'MODEL_API_KEY';`,
            "factory_runner",
          ).out,
        ).toBe("2");
        for (const name of [
          "'DB'",
          "'ASSETS'",
          "'model_api_key'",
          "'1KEY'",
          "'_KEY'",
          "'MODEL-KEY'",
          "''",
          `'K${"E".repeat(64)}'`,
        ]) {
          expectRejected(
            insert("00000000-0000-4000-8000-0000000000a3", name),
            /project_secret_names_name_check/,
          );
        }
        expectRejected(
          insert("00000000-0000-4000-8000-0000000000a4", "null"),
          /null value in column "name"/,
        );
        // BUCKET is a binding Foreman sets from ADR 0122 on (migration 0044).
        expectRejected(
          insert("00000000-0000-4000-8000-0000000000a7", "'BUCKET'"),
          /project_secret_names_name_not_bucket/,
        );
        expectRejected(
          insert("00000000-0000-4000-8000-0000000000a5", "'KEY'", "'not-a-uuid'"),
          /invalid input syntax for type uuid/,
        );
        expectRejected(
          sql(
            `insert into factory.project_secret_names (id, project_id, name, set_at, recorded_by)
               values ('00000000-0000-4000-8000-0000000000a6', '00000000-0000-4000-8000-0000000000ff', 'KEY', ${AT}, 'runner');`,
            "factory_runner",
          ),
          /project_secret_names_project_id_fkey/,
        );
      });

      it("gives the state API's and the receiver's roles no access", () => {
        for (const role of ["factory_api", "factory_ingest"]) {
          expectRejected(
            sql("select count(*) from factory.project_secret_names;", role),
            /permission denied/,
          );
          expectRejected(
            insert("00000000-0000-4000-8000-0000000000a7", "'KEY'", "null", role),
            /permission denied/,
          );
        }
      });
    });

    describe("Triage back on Claude Sonnet 5.5, and QA independence by family (migration 0029, D-451, D-452, O-162)", () => {
      const MOVE = "db/migrations/0029_triage_sonnet_qa_family.sql";
      const SONNET = "claude-sonnet-5-5";
      const logged = (): string =>
        sql(
          "select count(*) from factory.settings_log where key in ('model_routing_policy', 'model_catalog');",
        ).out;
      /** Runs the migration again; returns what psql printed on stderr (the NOTICEs). */
      const migrate = (): string => {
        const again = sql(readFileSync(MOVE, "utf8"));
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };
      type Catalog = { version: string; models: Record<string, Record<string, Json>> };
      /** The route QA gets on the stored settings after one builder run on the item. */
      const qaAfter = (
        bot: "developer" | "designer",
        model: string,
        modelFamily: string,
      ) => {
        const s = settings();
        return chooseRoute({
          role: "qa",
          taskType: "qa:review",
          earlierRuns: [{ bot, model, modelFamily }],
          settings: {
            policy: s.model_routing_policy ?? null,
            catalog: s.model_catalog ?? null,
            providers: s.model_providers_approved ?? null,
            outputNeeds: s.model_output_token_needs ?? null,
          },
        });
      };
      const own = {
        candidates: [
          { provider: "anthropic", model: "claude-opus-5-5", tier: "standard" },
        ],
        onCapacity: "wait",
      };

      it("routes Triage to Sonnet at Standard, keeps QA and the Council on DeepSeek V4 Pro, sets family, and logs one change", () => {
        // The policy as 0029 wrote it, from its log row. The first row that wrote 2026-11-21.1 is
        // 0029's own; a test that later restores the policy can log the same version again. 0038
        // has since routed QA's visual comparison (D-525), and 0041 removed that route (D-551).
        const written = sql(
          "select json_build_object('old', old_value, 'new', new_value) from factory.settings_log where key = 'model_routing_policy' and changed_by = 'migration' and new_value ->> 'version' = '2026-11-21.1' order by id limit 1;",
        );
        expect(written.ok, written.err).toBe(true);
        const change = JSON.parse(written.out) as { old: Json; new: Json };
        const by0029 = change.new;
        const triage = route("triage", "triage", by0029);
        if (!triage.routed) throw new Error(JSON.stringify(triage.noRoute));
        expect(triage.route).toEqual({
          taskType: "triage",
          provider: "anthropic",
          model: SONNET,
          family: "claude",
          tier: "standard",
          failFast: false,
          onCapacity: "wait",
          policyVersion: "2026-11-21.1",
          catalogVersion: SEEDED_MODEL_CATALOG.version,
          // At the cache read price 0025 set (O-150).
          price: seededRunPrice(SONNET),
        });
        for (const [role, taskType] of [
          ["qa", "qa:review"],
          ["council", "council"],
        ] as const) {
          const choice = route(role, taskType, by0029);
          if (!choice.routed) throw new Error(JSON.stringify(choice.noRoute));
          expect(choice.route).toMatchObject({
            provider: "deepinfra",
            model: DEEPSEEK_PRO,
            tier: "flex",
            policyVersion: "2026-11-21.1",
          });
        }
        // 0040 has since moved Triage to Kimi K2.6 (D-531) and 0068 QA's review and the Council to
        // DeepSeek V4.1 Flash (D-666), each read in its own block.
        const s = settings();
        expect(s.model_routing_policy).toEqual(SEEDED_ROUTING_POLICY);
        expect(
          (s.model_routing_policy as { qaIndependence: string }).qaIndependence,
        ).toBe("family");
        // The catalog is as 0027 left it, with Nemotron, which 0038 has since added (D-525). The
        // output needs are as 0019 left them: 0038 added one for QA's visual comparison and 0041
        // removed it (D-551). Sonnet has no output cap, and Triage needs 16000 tokens (hard rule
        // 4).
        expect(s.model_catalog).toEqual(SEEDED_MODEL_CATALOG);
        expect(s.model_output_token_needs).toEqual(SEEDED_OUTPUT_TOKEN_NEEDS);
        expect((s.model_catalog as Catalog).models[SONNET]).toEqual(
          WEEKLY_TEST_MODEL_CATALOG.models[SONNET],
        );
        expect((s.model_catalog as Catalog).models[SONNET]?.maxOutputTokens).toBeNull();
        expect((s.model_output_token_needs as Record<string, Json>).triage).toBe(
          CLOSE_ROUTES_OUTPUT_TOKEN_NEEDS.triage,
        );
        // One change, from the policy 0026 left: the only migration change from 2026-11-18.2,
        // as the version chain in 0019's block shows.
        expect(change).toEqual({
          old: DEEPSEEK_PRO_ROUTING_POLICY,
          new: TRIAGE_SONNET_ROUTING_POLICY,
        });
        expect(
          sql(
            "select count(*) from factory.settings_log where key = 'model_routing_policy' and changed_by = 'migration' and old_value ->> 'version' = '2026-11-18.2';",
          ).out,
        ).toBe("1");
      });

      it("admits QA after a Qwen3 Coder builder run, and refuses it after a builder run of its own family", () => {
        for (const bot of ["developer", "designer"] as const) {
          const choice = qaAfter(bot, QWEN_CODER, "qwen");
          if (!choice.routed) throw new Error(JSON.stringify(choice.noRoute));
          expect(choice.route).toMatchObject({
            model: DEEPSEEK_FLASH,
            family: "deepseek",
          });
        }
        // Another model id of the same family: admitted by model id, refused by family.
        const refused = qaAfter("developer", DEEPSEEK_PRO, "deepseek");
        expect(refused).toMatchObject({
          routed: false,
          noRoute: {
            rejected: [
              {
                model: DEEPSEEK_FLASH,
                failed: [
                  {
                    rule: "qa_independence",
                    detail: "the same model family as a Developer run on the item",
                  },
                ],
              },
            ],
          },
        });
      });

      it("changes nothing when it runs again, and names Triage's entry, which 0040 has since moved", () => {
        const before = settings();
        const count = logged();
        const notices = migrate();
        // Triage is no longer on 0026's entry nor on Sonnet (D-531).
        expect(notices).toContain("model_routing_policy.taskTypes.triage");
        expect(notices).not.toContain("qaIndependence");
        expect(settings()).toEqual(before);
        expect(logged()).toBe(count);
      });

      it("leaves an operator's own Triage entry with a NOTICE, and switches QA independence under the operator's version, marked", () => {
        const before = settings();
        const byHand = {
          ...DEEPSEEK_PRO_ROUTING_POLICY,
          version: "operator.1",
          taskTypes: { ...DEEPSEEK_PRO_ROUTING_POLICY.taskTypes, triage: own },
        };
        try {
          setByHand("model_routing_policy", byHand);
          const notices = migrate();
          expect(notices).toContain("model_routing_policy.taskTypes.triage");
          expect(notices).not.toContain("qaIndependence");
          expect(settings().model_routing_policy).toEqual({
            ...byHand,
            version: "operator.1+d451",
            qaIndependence: "family",
          });
          // Once QA independence is by family too, nothing is left to change: the version stays.
          const again = settings().model_routing_policy;
          expect(migrate()).toContain("model_routing_policy.taskTypes.triage");
          expect(settings().model_routing_policy).toEqual(again);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
        }
      });

      it("leaves a qaIndependence that is neither model_id nor family, with a NOTICE", () => {
        const before = settings();
        const odd = { ...SEEDED_ROUTING_POLICY, qaIndependence: "other" };
        try {
          setByHand("model_routing_policy", odd);
          expect(migrate()).toContain("model_routing_policy.qaIndependence");
          expect(settings().model_routing_policy).toEqual(odd);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
        }
      });

      it("moves Triage from 0026's entry only while the catalog lists Sonnet under Anthropic", () => {
        const before = settings();
        const catalog = before.model_catalog as Catalog;
        const elsewhere = {
          ...catalog,
          models: {
            ...catalog.models,
            [SONNET]: { ...(catalog.models[SONNET] ?? {}), provider: "other" },
          },
        };
        try {
          setByHand("model_routing_policy", DEEPSEEK_PRO_ROUTING_POLICY);
          setByHand("model_catalog", elsewhere);
          expect(migrate()).toContain("0029 moved no task type");
          // Triage stays on DeepSeek V4 Pro; QA independence still switches.
          expect(settings().model_routing_policy).toEqual({
            ...DEEPSEEK_PRO_ROUTING_POLICY,
            version: "2026-11-21.1",
            qaIndependence: "family",
          });
          expect(settings().model_catalog).toEqual(elsewhere);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", before.model_catalog ?? null);
        }
      });
    });

    it("seeds the usage-exhausted wait (migration 0003) and the cluster run limit of two (migration 0023, D-372)", () => {
      const values = sql(
        "select string_agg(key || '=' || value::text, ',' order by key) from factory.settings where key in ('usage_exhausted_wait_minutes', 'agent_cluster_max_active_runs');",
      );
      expect(values.out).toBe(
        "agent_cluster_max_active_runs=2,usage_exhausted_wait_minutes=30",
      );
      const index = sql("select to_regclass('factory.runs_active') is not null;");
      expect(index.out).toBe("t");
    });

    it("never replaces a cluster run limit already set (migration 0023, D-372)", () => {
      const RUN_LIMIT = "db/migrations/0023_cluster_run_limit.sql";
      const limit = (): string =>
        sql(
          "select value::text from factory.settings where key = 'agent_cluster_max_active_runs';",
        ).out;
      const set = (value: string, by: string) =>
        sql(
          `update factory.settings set value = '${value}'::jsonb, updated_by = '${by}', updated_at = ${AT} where key = 'agent_cluster_max_active_runs';`,
        );
      try {
        expect(set("3", "didi").ok).toBe(true);
        const again = sql(readFileSync(RUN_LIMIT, "utf8"));
        expect(again.ok, again.err).toBe(true);
        expect(limit()).toBe("3");
      } finally {
        expect(set("2", "migration").ok).toBe(true);
      }
    });

    describe("the trusted documentation sites (migration 0033, ADR 0119 slice 4c, D-474, O-172)", () => {
      const TRUSTED = "db/migrations/0033_trusted_docs_hosts.sql";
      const FIRST_LIST = [
        "developer.mozilla.org",
        "developers.cloudflare.com",
        "docs.github.com",
        "kubernetes.io",
        "node-postgres.com",
        "nodejs.org",
        "opentofu.org",
        "playwright.dev",
        "react.dev",
        "vite.dev",
        "vitest.dev",
        "www.postgresql.org",
        "www.typescriptlang.org",
        "www.windmill.dev",
      ];
      const row = () =>
        JSON.parse(
          sql(
            "select json_build_object('value', value, 'by', updated_by) from factory.settings where key = 'trusted_docs_hosts';",
          ).out,
        ) as { value: unknown; by: string };
      const logged = () =>
        Number(
          sql(
            "select count(*) from factory.settings_log where key = 'trusted_docs_hosts';",
          ).out,
        );

      it("seeds the first list of 14 hosts, sorted and canonical, as the runner reads it", () => {
        expect(row()).toEqual({ value: FIRST_LIST, by: "migration" });
        expect(readTrustedDocsHosts(row().value as Json)).toEqual(FIRST_LIST);
        expect([...FIRST_LIST].sort()).toEqual(FIRST_LIST);
        expect(
          sql(
            "select coalesce(old_value::text, '-') || ' by ' || changed_by from factory.settings_log where key = 'trusted_docs_hosts' order by id;",
          ).out,
        ).toBe("- by migration");
      });

      it("changes nothing when it runs again", () => {
        const before = logged();
        const again = sql(readFileSync(TRUSTED, "utf8"));
        expect(again.ok, again.err).toBe(true);
        expect(row()).toEqual({ value: FIRST_LIST, by: "migration" });
        expect(logged()).toBe(before);
      });

      it("never replaces a list an operator set, and adds no grant", () => {
        const set = (value: string, by: string) =>
          sql(
            `update factory.settings set value = '${value}'::jsonb, updated_by = '${by}', updated_at = ${AT} where key = 'trusted_docs_hosts';`,
          );
        try {
          expect(set('["vitest.dev"]', "didi").ok).toBe(true);
          const again = sql(readFileSync(TRUSTED, "utf8"));
          expect(again.ok, again.err).toBe(true);
          expect(row()).toEqual({ value: ["vitest.dev"], by: "didi" });
        } finally {
          expect(set(JSON.stringify(FIRST_LIST), "migration").ok).toBe(true);
        }
        // The state API reads settings, as before (0001), and still writes none.
        expectRejected(
          sql(
            "update factory.settings set value = '[]'::jsonb where key = 'trusted_docs_hosts';",
            "factory_api",
          ),
          /permission denied/,
        );
      });
    });

    describe("the shared model keys (migration 0035, D-499)", () => {
      const SHARED = "db/migrations/0035_shared_model_keys.sql";
      const row = () =>
        JSON.parse(
          sql(
            "select json_build_object('value', value, 'by', updated_by) from factory.settings where key = 'shared_model_keys';",
          ).out,
        ) as { value: unknown; by: string };
      const logged = () =>
        Number(
          sql(
            "select count(*) from factory.settings_log where key = 'shared_model_keys';",
          ).out,
        );

      it("seeds the rehearsal's keys as the shared ones, as the runner reads them, logged once", () => {
        expect(row()).toEqual({ value: { project: "rehearsal" }, by: "migration" });
        expect(readSharedModelKeys(row().value as Json)).toEqual({
          project: "rehearsal",
        });
        expect(logged()).toBe(1);
      });

      it("changes nothing when it runs again, and never replaces a value an operator set", () => {
        const before = logged();
        const again = sql(readFileSync(SHARED, "utf8"));
        expect(again.ok, again.err).toBe(true);
        expect(row()).toEqual({ value: { project: "rehearsal" }, by: "migration" });
        expect(logged()).toBe(before);
        const set = (value: string, by: string) =>
          sql(
            `update factory.settings set value = '${value}'::jsonb, updated_by = '${by}', updated_at = ${AT} where key = 'shared_model_keys';`,
          );
        try {
          expect(set('{"project": "foreman"}', "didi").ok).toBe(true);
          const once = sql(readFileSync(SHARED, "utf8"));
          expect(once.ok, once.err).toBe(true);
          expect(row()).toEqual({ value: { project: "foreman" }, by: "didi" });
        } finally {
          expect(set('{"project": "rehearsal"}', "migration").ok).toBe(true);
        }
      });
    });

    describe("the Designer's git identity (migration 0036, D-503)", () => {
      const IDENTITY = "db/migrations/0036_designer_identity.sql";
      const row = () =>
        JSON.parse(
          sql(
            "select json_build_object('value', value, 'by', updated_by) from factory.settings where key = 'designer_identity';",
          ).out,
        ) as { value: unknown; by: string };

      it("seeds the git email the Designer's image commits with, logged once", () => {
        expect(row()).toEqual({ value: "designer@foreman.invalid", by: "migration" });
        // The image sets `<role>@foreman.invalid`; the spec guard compares commits with this.
        expect(
          readFileSync("src/agent-images/opencode/repo-checkout.ts", "utf8"),
        ).toContain('["user.email", `${role}@foreman.invalid`]');
        expect(
          Number(
            sql(
              "select count(*) from factory.settings_log where key = 'designer_identity';",
            ).out,
          ),
        ).toBe(1);
      });

      it("changes nothing when it runs again", () => {
        const again = sql(readFileSync(IDENTITY, "utf8"));
        expect(again.ok, again.err).toBe(true);
        expect(row()).toEqual({ value: "designer@foreman.invalid", by: "migration" });
      });
    });

    describe("the projects' npm registry (migrations 0037 and 0065, D-505, O-187)", () => {
      const REGISTRIES = "db/migrations/0037_project_package_registries.sql";
      const FORM_PROJECTS = "db/migrations/0065_form_projects_registries.sql";
      const NPM = ["registry.npmjs.org"];
      const ALL = { "form-trial": NPM, "foreman-app": NPM, ankr: NPM, "r2-test": NPM };
      const value = () =>
        JSON.parse(
          sql("select value from factory.settings where key = 'package_registries';")
            .out,
        ) as Record<string, string[]>;
      const logged = () =>
        Number(
          sql(
            "select count(*) from factory.settings_log where key = 'package_registries';",
          ).out,
        );
      const set = (json: string) =>
        sql(
          `update factory.settings set value = '${json}'::jsonb, updated_by = 'didi', updated_at = ${AT} where key = 'package_registries';`,
        );
      const rerun = () => {
        const again = sql(readFileSync(REGISTRIES, "utf8"));
        expect(again.ok, again.err).toBe(true);
        const later = sql(readFileSync(FORM_PROJECTS, "utf8"));
        expect(later.ok, later.err).toBe(true);
      };

      it("gives form-trial, foreman-app, ankr and r2-test the npm registry, and changes nothing when it runs again", () => {
        expect(value()).toEqual(ALL);
        const before = logged();
        rerun();
        expect(logged()).toBe(before);
        expect(value()).toEqual(ALL);
      });

      it("adds only a missing entry, keeping every entry already set, as it was set", () => {
        try {
          expect(
            set(
              '{"rehearsal": ["registry.npmjs.org"], "form-trial": ["registry.example.test"]}',
            ).ok,
          ).toBe(true);
          rerun();
          expect(value()).toEqual({
            rehearsal: NPM,
            "form-trial": ["registry.example.test"],
            "foreman-app": NPM,
            ankr: NPM,
            "r2-test": NPM,
          });
        } finally {
          expect(set(JSON.stringify(ALL)).ok).toBe(true);
        }
      });
    });

    describe("QA's visual comparison on Nemotron 3.5 Super VL at DeepInfra Standard (migration 0038, D-525)", () => {
      const ROUTE = "db/migrations/0038_qa_visual_nemotron.sql";
      const logged = (): string =>
        sql(
          "select count(*) from factory.settings_log where key in ('model_routing_policy', 'model_catalog', 'model_output_token_needs');",
        ).out;
      /** Runs the migration again; returns what psql printed on stderr (the NOTICEs). */
      const migrate = (): string => {
        const again = sql(readFileSync(ROUTE, "utf8"));
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };
      /** Each migration change of `key` that `where` picks, as its value before and after. */
      const migrationChanges = (key: string, where: string) => {
        const read = sql(
          `select coalesce(json_agg(json_build_object('old', old_value, 'new', new_value) order by id), '[]') from factory.settings_log where key = '${key}' and changed_by = 'migration' and ${where};`,
        );
        expect(read.ok, read.err).toBe(true);
        return JSON.parse(read.out) as { old: Json; new: Json }[];
      };
      type Policy = { version: string; taskTypes: Record<string, Json> };
      type Catalog = { version: string; models: Record<string, Record<string, Json>> };
      /** The route QA's visual comparison gets on the stored settings after `earlierRuns`. */
      const visualAfter = (earlierRuns: EarlierRun[]) => {
        const s = settings();
        return chooseRoute({
          role: "qa",
          taskType: "qa:visual",
          earlierRuns,
          settings: {
            policy: s.model_routing_policy ?? null,
            catalog: s.model_catalog ?? null,
            providers: s.model_providers_approved ?? null,
            outputNeeds: s.model_output_token_needs ?? null,
          },
        });
      };
      /** `policy` without its "qa:visual" entry, under `version`. */
      const withoutVisual = (policy: Policy, version: string): Policy => ({
        ...policy,
        version,
        taskTypes: Object.fromEntries(
          Object.entries(policy.taskTypes).filter(([t]) => t !== "qa:visual"),
        ),
      });
      const own = {
        candidates: [
          { provider: "anthropic", model: "claude-opus-5-5", tier: "standard" },
        ],
        onCapacity: "wait",
      };
      // 0041 has since removed the route and the need this migration added (D-551). So each test
      // here starts from the two settings as 0040 left them, set by hand, and the block sets
      // today's back after.
      let today: Record<string, Json> = {};
      beforeAll(() => {
        today = settings();
        setByHand("model_routing_policy", TRIAGE_KIMI_ROUTING_POLICY);
        setByHand("model_output_token_needs", QA_VISUAL_OUTPUT_TOKEN_NEEDS);
      });
      afterAll(() => {
        setByHand("model_routing_policy", today.model_routing_policy ?? null);
        setByHand("model_output_token_needs", today.model_output_token_needs ?? null);
      });

      it("routes qa:visual to Nemotron at Standard, priced at Standard, and logs one change of each setting", () => {
        const choice = route("qa", "qa:visual");
        if (!choice.routed) throw new Error(JSON.stringify(choice.noRoute));
        expect(choice.route).toEqual({
          taskType: "qa:visual",
          provider: "deepinfra",
          model: NEMOTRON,
          family: "nemotron",
          tier: "standard",
          failFast: false,
          onCapacity: "wait",
          // 0039 has since moved the Designer (D-527), under new versions of both, and 0040
          // Triage (D-531), under a new policy version.
          policyVersion: TRIAGE_KIMI_ROUTING_POLICY.version,
          catalogVersion: SEEDED_MODEL_CATALOG.version,
          price: nemotronRunPrice(),
        });
        // A million of each token at Standard: 0.15 + 0.02 + 0.15 (a cache write at the input
        // rate, as DeepInfra lists no cache-write price) + 0.50.
        const million = {
          uncachedInput: 1_000_000,
          cachedInput: 1_000_000,
          cacheWriteInput: 1_000_000,
          output: 1_000_000,
        };
        expect(runCostUsd(choice.route.price, million, "standard")).toBe(0.82);
        // The catalog still lists Nemotron: 0041 left it (D-551).
        const s = settings();
        expect(s.model_catalog).toEqual(SEEDED_MODEL_CATALOG);
        expect((s.model_catalog as Catalog).models[NEMOTRON]).toEqual(NEMOTRON_ENTRY);
        // Hard rule 4: the need is below the model's cap of 16,384.
        expect(QA_VISUAL_OUTPUT_TOKEN_NEEDS["qa:visual"]).toBeLessThan(
          NEMOTRON_ENTRY.maxOutputTokens,
        );
        // The Council's visual call still has no route (D-270).
        const council = route("council", "council:visual");
        expect(council.routed).toBe(false);
        // One change of each setting, from the value 0029, 0027 and 0019 left. The versioned two
        // are the only migration changes from those versions, as the version chains in 0019's and
        // 0024's blocks show; the output needs' only other migration changes are 0019's,
        // 0041's and 0050's.
        expect(
          migrationChanges(
            "model_routing_policy",
            "old_value ->> 'version' = '2026-11-21.1'",
          ),
        ).toEqual([
          { old: TRIAGE_SONNET_ROUTING_POLICY, new: QA_VISUAL_ROUTING_POLICY },
        ]);
        expect(
          migrationChanges("model_catalog", "old_value ->> 'version' = '2026-11-19.1'"),
        ).toEqual([{ old: WEEKLY_TEST_MODEL_CATALOG, new: NEMOTRON_MODEL_CATALOG }]);
        expect(
          migrationChanges("model_output_token_needs", "old_value is not null"),
        ).toEqual([
          { old: FIRST_OUTPUT_TOKEN_NEEDS, new: CLOSE_ROUTES_OUTPUT_TOKEN_NEEDS },
          { old: CLOSE_ROUTES_OUTPUT_TOKEN_NEEDS, new: QA_VISUAL_OUTPUT_TOKEN_NEEDS },
          { old: QA_VISUAL_OUTPUT_TOKEN_NEEDS, new: CLOSE_ROUTES_OUTPUT_TOKEN_NEEDS },
          { old: CLOSE_ROUTES_OUTPUT_TOKEN_NEEDS, new: SEEDED_OUTPUT_TOKEN_NEEDS },
        ]);
      });

      it("admits it after Designer and Developer runs on Qwen3 Coder, and refuses it after a builder run of the nemotron family", () => {
        const admitted = visualAfter([
          { bot: "designer", model: QWEN_CODER, modelFamily: "qwen" },
          { bot: "developer", model: QWEN_CODER, modelFamily: "qwen" },
        ]);
        if (!admitted.routed) throw new Error(JSON.stringify(admitted.noRoute));
        expect(admitted.route).toMatchObject({ model: NEMOTRON, family: "nemotron" });
        // Another model id of the same family: refused by family (hard rule 1, D-452).
        for (const [bot, label] of [
          ["designer", "a Designer run"],
          ["developer", "a Developer run"],
        ] as const) {
          expect(
            visualAfter([
              { bot, model: "test/another-nemotron", modelFamily: "nemotron" },
            ]),
          ).toMatchObject({
            routed: false,
            noRoute: {
              rejected: [
                {
                  model: NEMOTRON,
                  failed: [
                    {
                      rule: "qa_independence",
                      detail: `the same model family as ${label} on the item`,
                    },
                  ],
                },
              ],
            },
          });
        }
      });

      it("changes nothing and prints no NOTICE when it runs again", () => {
        const before = settings();
        const count = logged();
        expect(migrate()).not.toContain("NOTICE");
        expect(settings()).toEqual(before);
        expect(logged()).toBe(count);
      });

      it("leaves an operator's own qa:visual entry with a NOTICE, and adds nothing to the policy", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const byHand = {
          ...policy,
          version: "operator.1",
          taskTypes: { ...policy.taskTypes, "qa:visual": own },
        };
        // Already the entry 0038 adds, under the operator's version: left with no NOTICE.
        const same = { ...policy, version: "operator.2" };
        try {
          setByHand("model_routing_policy", byHand);
          const notices = migrate();
          expect(notices).toContain("model_routing_policy.taskTypes.qa:visual");
          expect(notices).not.toContain("0038 added no route");
          expect(settings().model_routing_policy).toEqual(byHand);
          setByHand("model_routing_policy", same);
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_routing_policy).toEqual(same);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
        }
      });

      it("adds the entry under an operator's own policy or catalog version, marked", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const catalog = before.model_catalog as Catalog;
        const ownPolicy = withoutVisual(policy, "operator.1");
        const withoutNemotron = {
          version: "operator.cat",
          models: Object.fromEntries(
            Object.entries(catalog.models).filter(([model]) => model !== NEMOTRON),
          ),
        };
        try {
          setByHand("model_routing_policy", ownPolicy);
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_routing_policy).toEqual({
            ...ownPolicy,
            version: "operator.1+d525",
            taskTypes: {
              ...ownPolicy.taskTypes,
              "qa:visual": QA_VISUAL_ROUTING_POLICY.taskTypes["qa:visual"],
            },
          });
          // The catalog already had the entry: it is left as it is, under its version.
          expect(settings().model_catalog).toEqual(catalog);

          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", withoutNemotron);
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_catalog).toEqual({
            version: "operator.cat+d525",
            models: { ...withoutNemotron.models, [NEMOTRON]: NEMOTRON_ENTRY },
          });
          // The policy already routes qa:visual there, so it is left as it is.
          expect(settings().model_routing_policy).toEqual(before.model_routing_policy);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", before.model_catalog ?? null);
        }
      });

      it("adds no route, with a NOTICE, while the catalog lists the model under another provider", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const catalog = before.model_catalog as Catalog;
        const noVisual = withoutVisual(policy, TRIAGE_SONNET_ROUTING_POLICY.version);
        const elsewhere = {
          ...catalog,
          models: {
            ...catalog.models,
            [NEMOTRON]: { ...(catalog.models[NEMOTRON] ?? {}), provider: "other" },
          },
        };
        try {
          setByHand("model_routing_policy", noVisual);
          setByHand("model_catalog", elsewhere);
          const notices = migrate();
          expect(notices).toContain("0038 added no route");
          expect(notices).toContain(NEMOTRON);
          expect(settings().model_routing_policy).toEqual(noVisual);
          expect(settings().model_catalog).toEqual(elsewhere);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", before.model_catalog ?? null);
        }
      });

      it("adds the output need only where it is absent, and keeps a value already set", () => {
        const before = settings();
        const needs = before.model_output_token_needs as Record<string, Json>;
        const ownNeed = { ...needs, "qa:visual": 8000 };
        const withoutNeed = {
          ...Object.fromEntries(
            Object.entries(needs).filter(([t]) => t !== "qa:visual"),
          ),
          triage: 12000,
        };
        try {
          setByHand("model_output_token_needs", ownNeed);
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_output_token_needs).toEqual(ownNeed);
          // Absent: added, and every other need kept as it was set.
          setByHand("model_output_token_needs", withoutNeed);
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_output_token_needs).toEqual({
            ...withoutNeed,
            "qa:visual": 16000,
          });
          expect(settings().model_routing_policy).toEqual(before.model_routing_policy);
          expect(settings().model_catalog).toEqual(before.model_catalog);
        } finally {
          setByHand(
            "model_output_token_needs",
            before.model_output_token_needs ?? null,
          );
        }
      });
    });

    describe("the Designer on MiniMax M3 at DeepInfra Flex (migration 0039, D-527)", () => {
      const ROUTE = "db/migrations/0039_designer_minimax.sql";
      const logged = (): string =>
        sql(
          "select count(*) from factory.settings_log where key in ('model_routing_policy', 'model_catalog', 'model_output_token_needs');",
        ).out;
      /** Runs the migration again; returns what psql printed on stderr (the NOTICEs). */
      const migrate = (): string => {
        const again = sql(readFileSync(ROUTE, "utf8"));
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };
      /** Each migration change of `key` that `where` picks, as its value before and after. */
      const migrationChanges = (key: string, where: string) => {
        const read = sql(
          `select coalesce(json_agg(json_build_object('old', old_value, 'new', new_value) order by id), '[]') from factory.settings_log where key = '${key}' and changed_by = 'migration' and ${where};`,
        );
        expect(read.ok, read.err).toBe(true);
        return JSON.parse(read.out) as { old: Json; new: Json }[];
      };
      type Policy = { version: string; taskTypes: Record<string, Json> };
      type Catalog = { version: string; models: Record<string, Record<string, Json>> };
      /** The route `role` gets for `taskType` on the stored settings after `earlierRuns`. */
      const routeAfter = (
        role: AgentRole,
        taskType: string,
        earlierRuns: EarlierRun[],
      ) => {
        const s = settings();
        return chooseRoute({
          role,
          taskType,
          earlierRuns,
          settings: {
            policy: s.model_routing_policy ?? null,
            catalog: s.model_catalog ?? null,
            providers: s.model_providers_approved ?? null,
            outputNeeds: s.model_output_token_needs ?? null,
          },
        });
      };
      /** `policy` with the Designer on the entry 0024 set, under `version`. */
      const onQwen = (policy: Policy, version: string): Policy => ({
        ...policy,
        version,
        taskTypes: {
          ...policy.taskTypes,
          designer: QA_VISUAL_ROUTING_POLICY.taskTypes.designer,
        },
      });
      const own = {
        candidates: [
          { provider: "anthropic", model: "claude-opus-5-5", tier: "standard" },
        ],
        onCapacity: "wait",
      };

      it("routes the Designer to MiniMax M3 at Flex, priced at Flex, and logs one change of each versioned setting", () => {
        const choice = route("designer", "designer");
        if (!choice.routed) throw new Error(JSON.stringify(choice.noRoute));
        expect(choice.route).toEqual({
          taskType: "designer",
          provider: "deepinfra",
          model: MINIMAX,
          family: "minimax",
          tier: "flex",
          failFast: false,
          onCapacity: "wait",
          // 0040 has since moved Triage (D-531) and 0041 removed QA's visual route (D-551), each
          // under a new policy version.
          policyVersion: SEEDED_ROUTING_POLICY.version,
          catalogVersion: SEEDED_MODEL_CATALOG.version,
          price: miniMaxRunPrice(),
        });
        // A million of each token served at Flex: 0.224 + 0.0448 + 0.224 (a cache write at the
        // input rate, as DeepInfra lists no cache-write price) + 0.88.
        const million = {
          uncachedInput: 1_000_000,
          cachedInput: 1_000_000,
          cacheWriteInput: 1_000_000,
          output: 1_000_000,
        };
        expect(runCostUsd(choice.route.price, million, "flex")).toBe(1.3728);
        const s = settings();
        expect(s.model_routing_policy).toEqual(SEEDED_ROUTING_POLICY);
        expect(s.model_catalog).toEqual(SEEDED_MODEL_CATALOG);
        expect((s.model_catalog as Catalog).models[MINIMAX]).toEqual(MINIMAX_ENTRY);
        // Unchanged: the Designer needs 16000 tokens, below the model's cap of 16,384 (hard
        // rule 4).
        expect(s.model_output_token_needs).toEqual(SEEDED_OUTPUT_TOKEN_NEEDS);
        expect(SEEDED_OUTPUT_TOKEN_NEEDS.designer).toBeLessThan(
          MINIMAX_ENTRY.maxOutputTokens,
        );
        // Left as they are: the Developer on Qwen3 Coder, and the close task types on Sonnet.
        for (const [role, taskType, model] of [
          ["developer", "developer:code", QWEN_CODER],
          ["developer", "developer:infra", QWEN_CODER],
          ["designer", "designer:close", "claude-sonnet-5-5"],
        ] as const) {
          const left = route(role, taskType);
          if (!left.routed) throw new Error(JSON.stringify(left.noRoute));
          expect(left.route.model).toBe(model);
        }
        // One change of each versioned setting, from the value 0038 left: the only migration
        // changes from 2026-12-05.1, as the version chains in 0019's and 0024's blocks show.
        expect(
          migrationChanges(
            "model_routing_policy",
            "old_value ->> 'version' = '2026-12-05.1'",
          ),
        ).toEqual([
          { old: QA_VISUAL_ROUTING_POLICY, new: DESIGNER_MINIMAX_ROUTING_POLICY },
        ]);
        expect(
          migrationChanges("model_catalog", "old_value ->> 'version' = '2026-12-05.1'"),
        ).toEqual([{ old: NEMOTRON_MODEL_CATALOG, new: MINIMAX_MODEL_CATALOG }]);
      });

      it("admits QA's review after a Designer run on MiniMax M3: another family", () => {
        const after: EarlierRun[] = [
          { bot: "designer", model: MINIMAX, modelFamily: "minimax" },
        ];
        // QA's visual comparison was also admitted until 0041 removed its route (D-551).
        const choice = routeAfter("qa", "qa:review", after);
        if (!choice.routed) throw new Error(JSON.stringify(choice.noRoute));
        expect(choice.route).toMatchObject({
          model: DEEPSEEK_FLASH,
          family: "deepseek",
        });
      });

      it("changes nothing and prints no NOTICE when it runs again", () => {
        const before = settings();
        const count = logged();
        expect(migrate()).not.toContain("NOTICE");
        expect(settings()).toEqual(before);
        expect(logged()).toBe(count);
      });

      it("leaves an operator's own Designer entry with a NOTICE, and one already on MiniMax M3 with none", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const byHand = {
          ...policy,
          version: "operator.1",
          taskTypes: { ...policy.taskTypes, designer: own },
        };
        // Already the entry 0039 sets, under the operator's version: left with no NOTICE.
        const same = { ...policy, version: "operator.2" };
        try {
          setByHand("model_routing_policy", byHand);
          const notices = migrate();
          expect(notices).toContain("model_routing_policy.taskTypes.designer");
          expect(notices).not.toContain("0039 moved no route");
          expect(settings().model_routing_policy).toEqual(byHand);
          setByHand("model_routing_policy", same);
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_routing_policy).toEqual(same);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
        }
      });

      it("moves the entry 0024 set under an operator's own policy or catalog version, marked", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const catalog = before.model_catalog as Catalog;
        const ownPolicy = onQwen(policy, "operator.1");
        const withoutMiniMax = {
          version: "operator.cat",
          models: Object.fromEntries(
            Object.entries(catalog.models).filter(([model]) => model !== MINIMAX),
          ),
        };
        try {
          setByHand("model_routing_policy", ownPolicy);
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_routing_policy).toEqual({
            ...ownPolicy,
            version: "operator.1+d527",
            taskTypes: {
              ...ownPolicy.taskTypes,
              designer: SEEDED_ROUTING_POLICY.taskTypes.designer,
            },
          });
          // The catalog already had the entry: it is left as it is, under its version.
          expect(settings().model_catalog).toEqual(catalog);

          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", withoutMiniMax);
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_catalog).toEqual({
            version: "operator.cat+d527",
            models: { ...withoutMiniMax.models, [MINIMAX]: MINIMAX_ENTRY },
          });
          // The policy already routes the Designer there, so it is left as it is.
          expect(settings().model_routing_policy).toEqual(before.model_routing_policy);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", before.model_catalog ?? null);
        }
      });

      it("moves no route, with a NOTICE, while the catalog lists the model under another provider", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const catalog = before.model_catalog as Catalog;
        const stillOnQwen = onQwen(policy, QA_VISUAL_ROUTING_POLICY.version);
        const elsewhere = {
          ...catalog,
          models: {
            ...catalog.models,
            [MINIMAX]: { ...(catalog.models[MINIMAX] ?? {}), provider: "other" },
          },
        };
        try {
          setByHand("model_routing_policy", stillOnQwen);
          setByHand("model_catalog", elsewhere);
          const notices = migrate();
          expect(notices).toContain("0039 moved no route for designer");
          expect(notices).toContain(MINIMAX);
          expect(settings().model_routing_policy).toEqual(stillOnQwen);
          expect(settings().model_catalog).toEqual(elsewhere);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", before.model_catalog ?? null);
        }
      });
    });

    describe("Triage on Kimi K2.6 at DeepInfra Flex (migration 0040, D-531)", () => {
      const MOVE = "db/migrations/0040_triage_kimi.sql";
      const logged = (): string =>
        sql(
          "select count(*) from factory.settings_log where key in ('model_routing_policy', 'model_catalog', 'model_output_token_needs');",
        ).out;
      /** Runs the migration again; returns what psql printed on stderr (the NOTICEs). */
      const migrate = (): string => {
        const again = sql(readFileSync(MOVE, "utf8"));
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };
      /** Each migration change of `key` that `where` picks, as its value before and after. */
      const migrationChanges = (key: string, where: string) => {
        const read = sql(
          `select coalesce(json_agg(json_build_object('old', old_value, 'new', new_value) order by id), '[]') from factory.settings_log where key = '${key}' and changed_by = 'migration' and ${where};`,
        );
        expect(read.ok, read.err).toBe(true);
        return JSON.parse(read.out) as { old: Json; new: Json }[];
      };
      type Policy = { version: string; taskTypes: Record<string, Json> };
      type Catalog = { version: string; models: Record<string, Record<string, Json>> };
      /** `policy` with Triage on the entry 0029 set, under `version`. */
      const onSonnet = (policy: Policy, version: string): Policy => ({
        ...policy,
        version,
        taskTypes: {
          ...policy.taskTypes,
          triage: DESIGNER_MINIMAX_ROUTING_POLICY.taskTypes.triage,
        },
      });
      const own = {
        candidates: [
          { provider: "anthropic", model: "claude-opus-5-5", tier: "standard" },
        ],
        onCapacity: "wait",
      };

      it("routes Triage to Kimi K2.6 at Flex, priced at Flex, and logs one change of the policy only", () => {
        expect(TRIAGE_KIMI_ROUTING_POLICY.taskTypes.triage).toEqual({
          candidates: [{ provider: "deepinfra", model: KIMI, tier: "flex" }],
          onCapacity: "wait",
        });
        const choice = route("triage", "triage");
        if (!choice.routed) throw new Error(JSON.stringify(choice.noRoute));
        expect(choice.route).toEqual({
          taskType: "triage",
          provider: "deepinfra",
          model: KIMI,
          family: "kimi",
          // 0045 has since moved Triage to Standard (D-566), and 0041 removed QA's visual route
          // (D-551), each under a new policy version.
          tier: "standard",
          failFast: false,
          onCapacity: "wait",
          policyVersion: SEEDED_ROUTING_POLICY.version,
          catalogVersion: SEEDED_MODEL_CATALOG.version,
          price: kimiRunPrice(),
        });
        // A Triage run of about 14,000 input and 2,000 output tokens at Flex: 0.0084 + 0.0056.
        const triageRun = {
          uncachedInput: 14_000,
          cachedInput: 0,
          cacheWriteInput: 0,
          output: 2_000,
        };
        expect(runCostUsd(choice.route.price, triageRun, "flex")).toBe(0.014);
        const s = settings();
        expect(s.model_routing_policy).toEqual(SEEDED_ROUTING_POLICY);
        // The catalog has listed Kimi K2.6 since 0027 (D-429), unchanged.
        expect(s.model_catalog).toEqual(SEEDED_MODEL_CATALOG);
        expect((s.model_catalog as Catalog).models[KIMI]).toEqual(KIMI_ENTRY);
        // Unchanged: Triage needs 16000 tokens, below the model's cap of 16,384 (hard rule 4).
        expect(s.model_output_token_needs).toEqual(SEEDED_OUTPUT_TOKEN_NEEDS);
        expect(SEEDED_OUTPUT_TOKEN_NEEDS.triage).toBeLessThan(
          KIMI_ENTRY.maxOutputTokens,
        );
        // Left as they are: every other task type. 0068 has since moved QA's review and the
        // Council (D-666).
        for (const [role, taskType, model] of [
          ["developer", "developer:code", QWEN_CODER],
          ["designer", "designer", MINIMAX],
          ["qa", "qa:review", DEEPSEEK_FLASH],
          ["council", "council", DEEPSEEK_FLASH],
          ["developer", "developer:close", "claude-sonnet-5-5"],
        ] as const) {
          const left = route(role, taskType);
          if (!left.routed) throw new Error(JSON.stringify(left.noRoute));
          expect(left.route.model).toBe(model);
        }
        // One change of the policy, from the value 0039 left: the only migration change from
        // 2026-12-06.1, as the version chain in 0019's block shows. No change of the catalog.
        expect(
          migrationChanges(
            "model_routing_policy",
            "old_value ->> 'version' = '2026-12-06.1'",
          ),
        ).toEqual([
          { old: DESIGNER_MINIMAX_ROUTING_POLICY, new: TRIAGE_KIMI_ROUTING_POLICY },
        ]);
        expect(
          migrationChanges("model_catalog", "old_value ->> 'version' = '2026-12-06.1'"),
          // 0071's later one only.
        ).toEqual([{ old: MINIMAX_MODEL_CATALOG, new: SEEDED_MODEL_CATALOG }]);
      });

      it("changes nothing and prints no NOTICE when it runs again", () => {
        const before = settings();
        // As 0040 left Triage's entry: 0045 has since moved it to Standard (D-566).
        const asLeft = {
          ...(before.model_routing_policy as Policy),
          taskTypes: {
            ...(before.model_routing_policy as Policy).taskTypes,
            triage: TRIAGE_KIMI_ROUTING_POLICY.taskTypes.triage,
          },
        };
        try {
          setByHand("model_routing_policy", asLeft);
          const count = logged();
          expect(migrate()).not.toContain("NOTICE");
          expect(settings()).toEqual({ ...before, model_routing_policy: asLeft });
          expect(logged()).toBe(count);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
        }
      });

      it("leaves an operator's own Triage entry with a NOTICE, and one already on Kimi K2.6 with none", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const byHand = {
          ...policy,
          version: "operator.1",
          taskTypes: { ...policy.taskTypes, triage: own },
        };
        // Already the entry 0040 sets, under the operator's version: left with no NOTICE.
        const same = {
          ...policy,
          version: "operator.2",
          taskTypes: {
            ...policy.taskTypes,
            triage: TRIAGE_KIMI_ROUTING_POLICY.taskTypes.triage,
          },
        };
        try {
          setByHand("model_routing_policy", byHand);
          const notices = migrate();
          expect(notices).toContain("model_routing_policy.taskTypes.triage");
          expect(notices).not.toContain("0040 moved no route");
          expect(settings().model_routing_policy).toEqual(byHand);
          setByHand("model_routing_policy", same);
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_routing_policy).toEqual(same);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
        }
      });

      it("moves the entry 0029 set under an operator's own policy version, marked", () => {
        const before = settings();
        const ownPolicy = onSonnet(before.model_routing_policy as Policy, "operator.1");
        try {
          setByHand("model_routing_policy", ownPolicy);
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_routing_policy).toEqual({
            ...ownPolicy,
            version: "operator.1+d531",
            taskTypes: {
              ...ownPolicy.taskTypes,
              triage: TRIAGE_KIMI_ROUTING_POLICY.taskTypes.triage,
            },
          });
          expect(settings().model_catalog).toEqual(before.model_catalog);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
        }
      });

      it("moves no route, with a NOTICE, while the catalog lists the model under another provider or not at all", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const catalog = before.model_catalog as Catalog;
        const stillOnSonnet = onSonnet(policy, DESIGNER_MINIMAX_ROUTING_POLICY.version);
        const elsewhere = {
          ...catalog,
          models: {
            ...catalog.models,
            [KIMI]: { ...(catalog.models[KIMI] ?? {}), provider: "other" },
          },
        };
        const without = {
          ...catalog,
          models: Object.fromEntries(
            Object.entries(catalog.models).filter(([model]) => model !== KIMI),
          ),
        };
        try {
          setByHand("model_routing_policy", stillOnSonnet);
          for (const unpriced of [elsewhere, without]) {
            setByHand("model_catalog", unpriced);
            const notices = migrate();
            expect(notices).toContain("0040 moved no route for triage");
            expect(notices).toContain(KIMI);
            expect(settings().model_routing_policy).toEqual(stillOnSonnet);
            expect(settings().model_catalog).toEqual(unpriced);
          }
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", before.model_catalog ?? null);
        }
      });
    });

    describe("QA's visual comparison loses its route and output need (migration 0041, D-551)", () => {
      const REMOVE = "db/migrations/0041_qa_visual_route_removed.sql";
      const logged = (): string =>
        sql(
          "select count(*) from factory.settings_log where key in ('model_routing_policy', 'model_catalog', 'model_output_token_needs');",
        ).out;
      /** Runs the migration again; returns what psql printed on stderr (the NOTICEs). */
      const migrate = (): string => {
        const again = sql(readFileSync(REMOVE, "utf8"));
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };
      /** Each migration change of `key` that `where` picks, as its value before and after. */
      const migrationChanges = (key: string, where: string) => {
        const read = sql(
          `select coalesce(json_agg(json_build_object('old', old_value, 'new', new_value) order by id), '[]') from factory.settings_log where key = '${key}' and changed_by = 'migration' and ${where};`,
        );
        expect(read.ok, read.err).toBe(true);
        return JSON.parse(read.out) as { old: Json; new: Json }[];
      };
      type Policy = { version: string; taskTypes: Record<string, Json> };
      type Catalog = { version: string; models: Record<string, Record<string, Json>> };
      const own = {
        candidates: [
          { provider: "deepinfra", model: "test/own-model", tier: "standard" },
        ],
        onCapacity: "wait",
      };

      it("removes the entry and the need 0038 added, logs one change of each, and leaves the catalog", () => {
        const s = settings();
        expect(s.model_routing_policy).toEqual(SEEDED_ROUTING_POLICY);
        expect(s.model_output_token_needs).toEqual(SEEDED_OUTPUT_TOKEN_NEEDS);
        // Every other task type is as 0040 left it; 0045 has since moved Triage to Standard (D-566).
        const { "qa:visual": removed, ...kept } = TRIAGE_KIMI_ROUTING_POLICY.taskTypes;
        expect(removed).toEqual(QA_VISUAL_ROUTING_POLICY.taskTypes["qa:visual"]);
        expect(QA_VISUAL_REMOVED_ROUTING_POLICY.taskTypes).toEqual(kept);
        expect(s.model_output_token_needs).not.toHaveProperty("qa:visual");
        // Neither visual task type has a route now: the Council's never had one (D-270).
        expect(route("qa", "qa:visual").routed).toBe(false);
        expect(route("council", "council:visual").routed).toBe(false);
        // The catalog still lists Nemotron, under 0071's version.
        expect(s.model_catalog).toEqual(SEEDED_MODEL_CATALOG);
        expect((s.model_catalog as Catalog).version).toBe("2026-12-31.1");
        expect((s.model_catalog as Catalog).models[NEMOTRON]).toEqual(NEMOTRON_ENTRY);
        // One change of each, from the value 0040 and 0038 left: the only migration changes from
        // those values, as the version chain in 0019's block shows for the policy.
        expect(
          migrationChanges(
            "model_routing_policy",
            "old_value ->> 'version' = '2026-12-07.1'",
          ),
        ).toEqual([
          { old: TRIAGE_KIMI_ROUTING_POLICY, new: QA_VISUAL_REMOVED_ROUTING_POLICY },
        ]);
        expect(
          migrationChanges(
            "model_output_token_needs",
            `old_value = '${JSON.stringify(QA_VISUAL_OUTPUT_TOKEN_NEEDS)}'::jsonb`,
          ),
        ).toEqual([
          { old: QA_VISUAL_OUTPUT_TOKEN_NEEDS, new: CLOSE_ROUTES_OUTPUT_TOKEN_NEEDS },
        ]);
        expect(
          migrationChanges("model_catalog", "old_value ->> 'version' = '2026-12-06.1'"),
          // 0071's later one only.
        ).toEqual([{ old: MINIMAX_MODEL_CATALOG, new: SEEDED_MODEL_CATALOG }]);
      });

      it("changes nothing and prints no NOTICE when it runs again", () => {
        const before = settings();
        const count = logged();
        expect(migrate()).not.toContain("NOTICE");
        expect(settings()).toEqual(before);
        expect(logged()).toBe(count);
      });

      it("leaves an operator's own qa:visual entry and need, each with a NOTICE", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const needs = before.model_output_token_needs as Record<string, Json>;
        const ownEntry = {
          ...policy,
          version: "operator.1",
          taskTypes: { ...policy.taskTypes, "qa:visual": own },
        };
        const ownNeed = { ...needs, "qa:visual": 8000 };
        try {
          setByHand("model_routing_policy", ownEntry);
          setByHand("model_output_token_needs", ownNeed);
          const notices = migrate();
          expect(notices).toContain("model_routing_policy.taskTypes.qa:visual");
          expect(notices).toContain("model_output_token_needs.qa:visual");
          expect(settings().model_routing_policy).toEqual(ownEntry);
          expect(settings().model_output_token_needs).toEqual(ownNeed);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand(
            "model_output_token_needs",
            before.model_output_token_needs ?? null,
          );
        }
      });

      it("removes the entry 0038 added under an operator's own policy version, marked, and keeps every other need", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const needs = before.model_output_token_needs as Record<string, Json>;
        const withVisual = {
          ...policy,
          version: "operator.1",
          taskTypes: {
            ...policy.taskTypes,
            "qa:visual": QA_VISUAL_ROUTING_POLICY.taskTypes["qa:visual"],
          },
        };
        const withNeed = { ...needs, triage: 12000, "qa:visual": 16000 };
        try {
          setByHand("model_routing_policy", withVisual);
          setByHand("model_output_token_needs", withNeed);
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_routing_policy).toEqual({
            ...policy,
            version: "operator.1+d551",
          });
          expect(settings().model_output_token_needs).toEqual({
            ...needs,
            triage: 12000,
          });
          expect(settings().model_catalog).toEqual(before.model_catalog);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand(
            "model_output_token_needs",
            before.model_output_token_needs ?? null,
          );
        }
      });
    });

    describe("Triage on Kimi K2.6 at DeepInfra Standard (migration 0045, D-566)", () => {
      const MOVE = "db/migrations/0045_triage_kimi_standard.sql";
      const logged = (): string =>
        sql(
          "select count(*) from factory.settings_log where key in ('model_routing_policy', 'model_catalog', 'model_output_token_needs');",
        ).out;
      /** Runs the migration again; returns what psql printed on stderr (the NOTICEs). */
      const migrate = (): string => {
        const again = sql(readFileSync(MOVE, "utf8"));
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };
      /** Each migration change of `key` that `where` picks, as its value before and after. */
      const migrationChanges = (key: string, where: string) => {
        const read = sql(
          `select coalesce(json_agg(json_build_object('old', old_value, 'new', new_value) order by id), '[]') from factory.settings_log where key = '${key}' and changed_by = 'migration' and ${where};`,
        );
        expect(read.ok, read.err).toBe(true);
        return JSON.parse(read.out) as { old: Json; new: Json }[];
      };
      type Policy = { version: string; taskTypes: Record<string, Json> };
      /** `policy` with Triage on the entry 0040 set, under `version`. */
      const onFlex = (policy: Policy, version: string): Policy => ({
        ...policy,
        version,
        taskTypes: {
          ...policy.taskTypes,
          triage: TRIAGE_KIMI_ROUTING_POLICY.taskTypes.triage,
        },
      });

      it("routes Triage to Kimi K2.6 at Standard, priced at Standard, and logs one change of the policy only", () => {
        const choice = route("triage", "triage");
        if (!choice.routed) throw new Error(JSON.stringify(choice.noRoute));
        expect(choice.route).toEqual({
          taskType: "triage",
          provider: "deepinfra",
          model: KIMI,
          family: "kimi",
          tier: "standard",
          failFast: false,
          onCapacity: "wait",
          policyVersion: SEEDED_ROUTING_POLICY.version,
          catalogVersion: SEEDED_MODEL_CATALOG.version,
          price: kimiRunPrice(),
        });
        // A Triage run of about 14,000 input and 2,000 output tokens at Standard: 0.0105 + 0.007.
        const triageRun = {
          uncachedInput: 14_000,
          cachedInput: 0,
          cacheWriteInput: 0,
          output: 2_000,
        };
        expect(runCostUsd(choice.route.price, triageRun, "standard")).toBe(0.0175);
        const s = settings();
        expect(s.model_routing_policy).toEqual(SEEDED_ROUTING_POLICY);
        expect(s.model_catalog).toEqual(SEEDED_MODEL_CATALOG);
        expect(s.model_output_token_needs).toEqual(SEEDED_OUTPUT_TOKEN_NEEDS);
        // Every other task type is as 0041 left it; 0050 has since added the app's chat (D-595),
        // and 0068 moved QA's review and the Council (D-666).
        const { triage: before, ...rest } = QA_VISUAL_REMOVED_ROUTING_POLICY.taskTypes;
        const { triage: after, ...kept } = (s.model_routing_policy as Policy).taskTypes;
        expect(before).toEqual(TRIAGE_KIMI_ROUTING_POLICY.taskTypes.triage);
        expect(after).toEqual(SEEDED_ROUTING_POLICY.taskTypes.triage);
        expect(kept).toEqual({
          ...rest,
          chat: SEEDED_ROUTING_POLICY.taskTypes.chat,
          "qa:review": SEEDED_ROUTING_POLICY.taskTypes["qa:review"],
          council: SEEDED_ROUTING_POLICY.taskTypes.council,
        });
        // One change of the policy, from the value 0041 left; no change of the catalog.
        expect(
          migrationChanges(
            "model_routing_policy",
            "old_value ->> 'version' = '2026-12-10.1'",
          ),
        ).toEqual([
          {
            old: QA_VISUAL_REMOVED_ROUTING_POLICY,
            new: TRIAGE_STANDARD_ROUTING_POLICY,
          },
        ]);
        expect(
          migrationChanges("model_catalog", "old_value ->> 'version' = '2026-12-06.1'"),
          // 0071's later one only.
        ).toEqual([{ old: MINIMAX_MODEL_CATALOG, new: SEEDED_MODEL_CATALOG }]);
      });

      it("changes nothing and prints no NOTICE when it runs again", () => {
        const before = settings();
        const count = logged();
        expect(migrate()).not.toContain("NOTICE");
        expect(settings()).toEqual(before);
        expect(logged()).toBe(count);
      });

      it("leaves an operator's own Triage entry with a NOTICE", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const byHand = {
          ...policy,
          version: "operator.1",
          taskTypes: {
            ...policy.taskTypes,
            triage: {
              candidates: [
                { provider: "anthropic", model: "claude-sonnet-5-5", tier: "standard" },
              ],
              onCapacity: "wait",
            },
          },
        };
        try {
          setByHand("model_routing_policy", byHand);
          expect(migrate()).toContain("model_routing_policy.taskTypes.triage");
          expect(settings().model_routing_policy).toEqual(byHand);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
        }
      });

      it("moves the entry 0040 set under an operator's own policy version, marked", () => {
        const before = settings();
        const ownPolicy = onFlex(before.model_routing_policy as Policy, "operator.1");
        try {
          setByHand("model_routing_policy", ownPolicy);
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_routing_policy).toEqual({
            ...ownPolicy,
            version: "operator.1+d566",
            taskTypes: {
              ...ownPolicy.taskTypes,
              triage: SEEDED_ROUTING_POLICY.taskTypes.triage,
            },
          });
          expect(settings().model_catalog).toEqual(before.model_catalog);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
        }
      });
    });

    describe("the app's chat on Claude Sonnet 5.5 (migration 0050, D-595)", () => {
      const migrate = (): void => {
        const again = sql(
          readFileSync("db/migrations/0050_app_chat_route.sql", "utf8"),
        );
        expect(again.ok, again.err).toBe(true);
      };
      type Policy = { version: string; taskTypes: Record<string, Json> };

      it("adds its route and its output need, and leaves every other one", () => {
        const s = settings();
        // 0054 has since moved the route to DeepInfra (D-609), so 0050's own change is read from
        // the settings log.
        expect(s.model_output_token_needs).toEqual(SEEDED_OUTPUT_TOKEN_NEEDS);
        const change = sql(
          "select json_build_object('old', old_value, 'new', new_value) from factory.settings_log where key = 'model_routing_policy' and changed_by = 'migration' and old_value ->> 'version' = '2026-12-15.1';",
        );
        expect(JSON.parse(change.out)).toEqual({
          old: TRIAGE_STANDARD_ROUTING_POLICY,
          new: CHAT_SONNET_ROUTING_POLICY,
        });
      });

      it("changes nothing when it runs again, and never replaces an operator's own entries", () => {
        const before = settings();
        migrate();
        expect(settings()).toEqual(before);
        const policy = before.model_routing_policy as Policy;
        const byHand = {
          ...policy,
          version: "operator.1",
          taskTypes: { ...policy.taskTypes, chat: policy.taskTypes.council ?? null },
        };
        const needs = { ...SEEDED_OUTPUT_TOKEN_NEEDS, chat: 4000 };
        try {
          setByHand("model_routing_policy", byHand);
          setByHand("model_output_token_needs", needs);
          migrate();
          expect(settings().model_routing_policy).toEqual(byHand);
          expect(settings().model_output_token_needs).toEqual(needs);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand(
            "model_output_token_needs",
            before.model_output_token_needs ?? null,
          );
        }
      });

      it("adds the route to an operator's own policy, marked", () => {
        const before = settings();
        const { chat, ...taskTypes } = CHAT_SONNET_ROUTING_POLICY.taskTypes;
        const own = { ...CHAT_SONNET_ROUTING_POLICY, version: "operator.1", taskTypes };
        try {
          setByHand("model_routing_policy", own);
          migrate();
          expect(settings().model_routing_policy).toEqual({
            ...own,
            version: "operator.1+d595",
            taskTypes: { ...taskTypes, chat },
          });
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
        }
      });
    });

    describe("the app's chat on DeepSeek V4 Pro on DeepInfra (migration 0054, D-609)", () => {
      /** Runs the migration again; returns what psql printed on stderr (the NOTICEs). */
      const migrate = (): string => {
        const again = sql(readFileSync("db/migrations/0054_chat_deepseek.sql", "utf8"));
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };
      type Policy = { version: string; taskTypes: Record<string, Json> };

      it("moves the chat, and leaves every other task type", () => {
        const { chat, ...rest } = (settings().model_routing_policy as Policy).taskTypes;
        expect(chat).toEqual({
          candidates: [
            { provider: "deepinfra", model: DEEPSEEK_PRO, tier: "standard" },
          ],
          onCapacity: "wait",
        });
        // 0068 has since moved QA's review and the Council (D-666).
        expect(rest).toEqual({
          ...TRIAGE_STANDARD_ROUTING_POLICY.taskTypes,
          "qa:review": SEEDED_ROUTING_POLICY.taskTypes["qa:review"],
          council: SEEDED_ROUTING_POLICY.taskTypes.council,
        });
      });

      it("changes nothing and prints no NOTICE when it runs again", () => {
        const before = settings();
        expect(migrate()).not.toContain("NOTICE");
        expect(settings()).toEqual(before);
      });

      it("leaves an operator's own chat entry with a NOTICE", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const byHand = {
          ...policy,
          version: "operator.1",
          taskTypes: { ...policy.taskTypes, chat: policy.taskTypes.council ?? null },
        };
        try {
          setByHand("model_routing_policy", byHand);
          expect(migrate()).toContain("model_routing_policy.taskTypes.chat");
          expect(settings().model_routing_policy).toEqual(byHand);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
        }
      });

      it("moves the entry 0050 set under an operator's own policy version, marked", () => {
        const before = settings();
        const own = { ...CHAT_SONNET_ROUTING_POLICY, version: "operator.1" };
        try {
          setByHand("model_routing_policy", own);
          expect(migrate()).not.toContain("NOTICE");
          expect(settings().model_routing_policy).toEqual({
            ...CHAT_DEEPSEEK_ROUTING_POLICY,
            version: "operator.1+d609",
          });
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
        }
      });

      it("moves no route while the catalog does not list the model", () => {
        const before = settings();
        const catalog = before.model_catalog as { models: Record<string, Json> };
        const models = Object.fromEntries(
          Object.entries(catalog.models).filter(([model]) => model !== DEEPSEEK_PRO),
        );
        try {
          setByHand("model_routing_policy", CHAT_SONNET_ROUTING_POLICY);
          setByHand("model_catalog", { ...catalog, models });
          expect(migrate()).toContain("0054 moved no route for the chat");
          expect(settings().model_routing_policy).toEqual(CHAT_SONNET_ROUTING_POLICY);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", before.model_catalog ?? null);
        }
      });
    });

    describe("QA's review and the Council on DeepSeek V4.1 Flash (migration 0068, D-666)", () => {
      /** Runs the migration again; returns what psql printed on stderr (the NOTICEs). */
      const migrate = (): string => {
        const again = sql(
          readFileSync("db/migrations/0068_qa_council_flash.sql", "utf8"),
        );
        expect(again.ok, again.err).toBe(true);
        return again.err;
      };
      type Policy = { version: string; taskTypes: Record<string, Json> };
      const onPro = CHAT_DEEPSEEK_ROUTING_POLICY.taskTypes.council;

      it("moves the two, at the Flex price, and leaves every other task type, Triage's included", () => {
        for (const [role, taskType] of [
          ["qa", "qa:review"],
          ["council", "council"],
        ] as const) {
          const choice = route(role, taskType);
          if (!choice.routed) throw new Error(JSON.stringify(choice.noRoute));
          expect(choice.route).toMatchObject({
            provider: "deepinfra",
            model: DEEPSEEK_FLASH,
            family: "deepseek",
            tier: "flex",
            onCapacity: "wait",
            price: deepSeekFlashRunPrice(),
          });
        }
        expect(settings().model_routing_policy).toEqual(SEEDED_ROUTING_POLICY);
        const change = sql(
          "select json_agg(json_build_object('old', old_value, 'new', new_value)) from factory.settings_log where key = 'model_routing_policy' and changed_by = 'migration' and old_value ->> 'version' = '2026-12-28.1';",
        );
        expect(JSON.parse(change.out)).toEqual([
          { old: CHAT_DEEPSEEK_ROUTING_POLICY, new: SEEDED_ROUTING_POLICY },
        ]);
      });

      it("changes nothing and prints no NOTICE when it runs again", () => {
        const before = settings();
        expect(migrate()).not.toContain("NOTICE");
        expect(settings()).toEqual(before);
      });

      it("leaves an operator's own entry with a NOTICE, and moves the other under their version, marked", () => {
        const before = settings();
        const policy = before.model_routing_policy as Policy;
        const own = policy.taskTypes.triage ?? null;
        const byHand = {
          ...policy,
          version: "operator.1",
          taskTypes: { ...policy.taskTypes, "qa:review": own, council: onPro },
        };
        try {
          setByHand("model_routing_policy", byHand);
          const notices = migrate();
          expect(notices).toContain("model_routing_policy.taskTypes.qa:review");
          expect(notices).not.toContain("taskTypes.council");
          expect(settings().model_routing_policy).toEqual({
            ...SEEDED_ROUTING_POLICY,
            version: "operator.1+d666",
            taskTypes: { ...SEEDED_ROUTING_POLICY.taskTypes, "qa:review": own },
          });
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
        }
      });

      it("moves no route while the catalog does not list the model", () => {
        const before = settings();
        const catalog = before.model_catalog as { models: Record<string, Json> };
        const models = Object.fromEntries(
          Object.entries(catalog.models).filter(([model]) => model !== DEEPSEEK_FLASH),
        );
        try {
          setByHand("model_routing_policy", CHAT_DEEPSEEK_ROUTING_POLICY);
          setByHand("model_catalog", { ...catalog, models });
          const notices = migrate();
          expect(notices).toContain("0068 moved no route for qa:review");
          expect(notices).toContain("0068 moved no route for council");
          expect(settings().model_routing_policy).toEqual(CHAT_DEEPSEEK_ROUTING_POLICY);
        } finally {
          setByHand("model_routing_policy", before.model_routing_policy ?? null);
          setByHand("model_catalog", before.model_catalog ?? null);
        }
      });
    });

    it("keeps a usage-exhausted cause and retry-after on usage_exhausted ends only", () => {
      const end = (fields: string) =>
        sql(
          `update factory.runs set ${fields} where id = '${ID.run}';`,
          "factory_runner",
        );
      const at = `ended_at = ${AT}`;
      expectRejected(
        end(`${at}, outcome = 'usage_exhausted'`),
        /runs_usage_exhausted_detail/,
      );
      expectRejected(
        end(`${at}, outcome = 'success', usage_exhausted_cause = 'rate_limit'`),
        /runs_usage_exhausted_detail/,
      );
      expectRejected(
        end("usage_exhausted_cause = 'rate_limit'"),
        /runs_usage_exhausted_detail/,
      );
      expectRejected(
        end(`${at}, outcome = 'fail', retry_after_seconds = 60`),
        /runs_usage_exhausted_detail/,
      );
      expectRejected(
        end(`${at}, outcome = 'usage_exhausted', usage_exhausted_cause = 'tired'`),
        /check constraint/,
      );
      expectRejected(end("pr_number = 0"), /check constraint/);
      const ok = sql(
        `update factory.runs set ${at}, outcome = 'usage_exhausted', usage_exhausted_cause = 'out_of_credit',
           retry_after_seconds = 120, pr_number = 7 where id = '${ID.run}' returning usage_exhausted_cause;`,
        "factory_runner",
      );
      expect(ok.ok, ok.err).toBe(true);
      expect(ok.out).toBe("out_of_credit");
    });

    it("requires a commit on evidence a head-commit guard reads", () => {
      expectRejected(
        sql(
          `insert into factory.evidence (id, node_id, kind, ref, recorded_by, recorded_at)
         values (gen_random_uuid(), '${ID.node}', 'ci_run', 'run/2', 'runner', ${AT});`,
          "factory_runner",
        ),
        /check constraint/,
      );
    });

    it("allows merge_check evidence only with its commit (migration 0010)", () => {
      const check = (sha: string) =>
        sql(
          `insert into factory.evidence (id, node_id, kind, ref, commit_sha, payload, recorded_by, recorded_at)
         values (gen_random_uuid(), '${ID.node}', 'merge_check', 'm', ${sha}, '{"pr": 7, "mergeable": true}', 'runner', ${AT});`,
          "factory_runner",
        );
      expectRejected(check("null"), /evidence_merge_check_commit/);
      const ok = check(`'${SHA}'`);
      expect(ok.ok, ok.err).toBe(true);
      expectRejected(
        sql(
          `insert into factory.evidence (id, node_id, kind, ref, commit_sha, recorded_by, recorded_at)
         values (gen_random_uuid(), '${ID.node}', 'merge_check', 'm', '${SHA}', 'developer', ${AT});`,
          "factory_api",
        ),
        /row-level security/,
      );
    });

    it("allows the staging kinds only with their commit, keyed by the runner and never by ingestion (migration 0011)", () => {
      for (const kind of ["staging_deploy", "staging_no_result"]) {
        const insert = (sha: string, key: string) =>
          sql(
            `insert into factory.evidence (id, node_id, kind, ref, commit_sha, recorded_by, recorded_at, ingest_key)
         values (gen_random_uuid(), '${ID.node}', '${kind}', 's', ${sha}, 'runner', ${AT}, ${key});`,
            "factory_runner",
          );
        expectRejected(insert("null", "null"), /evidence_staging_commit/);
        const ok = insert(`'${SHA}'`, `'runner:${kind}:1'`);
        expect(ok.ok, ok.err).toBe(true);
        expectRejected(insert(`'${SHA}'`, `'runner:${kind}:1'`), /unique/);
        expectRejected(
          sql(
            `insert into factory.evidence (id, node_id, kind, ref, commit_sha, recorded_by, recorded_at, ingest_key)
         values (gen_random_uuid(), '${ID.node}', '${kind}', 's', '${SHA}', 'github', ${AT}, 'github:${kind}:2');`,
            "factory_ingest",
          ),
          /row-level security/,
        );
      }
      const keyedCheck = sql(
        `insert into factory.evidence (id, node_id, kind, ref, commit_sha, payload, recorded_by, recorded_at, ingest_key)
         values (gen_random_uuid(), '${ID.node}', 'staging_check', 's', '${SHA}', '{"pass": true}', 'runner', ${AT}, 'runner:staging_check:1');`,
        "factory_runner",
      );
      expect(keyedCheck.ok, keyedCheck.err).toBe(true);
      expectRejected(
        sql(
          `insert into factory.evidence (id, node_id, kind, ref, commit_sha, recorded_by, recorded_at, ingest_key)
         values (gen_random_uuid(), '${ID.node}', 'test_report', 's', '${SHA}', 'runner', ${AT}, 'runner:test_report:1');`,
          "factory_runner",
        ),
        /evidence_ingest_key_kinds/,
      );
    });

    it("lets ingestion record CI's preview check under a key, with its commit and no run, and nothing more (migration 0021)", () => {
      const preview = (role: string, key: string, sha = `'${SHA}'`, run = "null") =>
        sql(
          `insert into factory.evidence (id, node_id, run_id, kind, ref, commit_sha, payload, recorded_by, recorded_at, ingest_key)
         values (gen_random_uuid(), '${ID.node}', ${run}, 'preview_check', 'p', ${sha}, '{"pass": true}', 'github', ${AT}, ${key});`,
          role,
        );
      const ok = preview("factory_ingest", "'github:preview_check:0021:1'");
      expect(ok.ok, ok.err).toBe(true);
      expectRejected(
        preview("factory_ingest", "'github:preview_check:0021:1'"),
        /unique/,
      );
      expectRejected(preview("factory_ingest", "null"), /row-level security/);
      expectRejected(
        preview(
          "factory_ingest",
          "'github:preview_check:0021:2'",
          `'${SHA}'`,
          `'${ID.run}'`,
        ),
        /row-level security/,
      );
      expectRejected(
        preview("factory_ingest", "'github:preview_check:0021:3'", "null"),
        /check constraint/,
      );
      expectRejected(
        preview("factory_api", "'github:preview_check:0021:4'"),
        /row-level security/,
      );
      for (const kind of ["staging_check", "test_report", "qa_verdict"]) {
        expectRejected(
          sql(
            `insert into factory.evidence (id, node_id, kind, ref, commit_sha, payload, recorded_by, recorded_at, ingest_key)
         values (gen_random_uuid(), '${ID.node}', '${kind}', 'p', '${SHA}', '{}', 'github', ${AT}, 'github:${kind}:0021');`,
            "factory_ingest",
          ),
          /row-level security|evidence_ingest_key_kinds|check constraint/,
        );
      }
    });

    it("allows a failed staging deploy only with its commit, keyed by the runner and never by ingestion (migration 0012)", () => {
      const insert = (sha: string, key: string) =>
        sql(
          `insert into factory.evidence (id, node_id, kind, ref, commit_sha, recorded_by, recorded_at, ingest_key)
         values (gen_random_uuid(), '${ID.node}', 'staging_deploy_failed', 's', ${sha}, 'runner', ${AT}, ${key});`,
          "factory_runner",
        );
      expectRejected(insert("null", "null"), /evidence_staging_commit/);
      const ok = insert(`'${SHA}'`, `'github:staging_deploy_failed:1'`);
      expect(ok.ok, ok.err).toBe(true);
      expectRejected(insert(`'${SHA}'`, `'github:staging_deploy_failed:1'`), /unique/);
      expectRejected(
        sql(
          `insert into factory.evidence (id, node_id, kind, ref, commit_sha, recorded_by, recorded_at, ingest_key)
         values (gen_random_uuid(), '${ID.node}', 'staging_deploy_failed', 's', '${SHA}', 'github', ${AT}, 'github:staging_deploy_failed:2');`,
          "factory_ingest",
        ),
        /row-level security/,
      );
      // The 0011 kinds keep their rules.
      expectRejected(
        sql(
          `insert into factory.evidence (id, node_id, kind, ref, commit_sha, recorded_by, recorded_at)
         values (gen_random_uuid(), '${ID.node}', 'staging_deploy', 's', null, 'runner', ${AT});`,
          "factory_runner",
        ),
        /evidence_staging_commit/,
      );
    });

    it("allows a failure count only with its run, keyed by the runner and never by the API or ingestion (migration 0013)", () => {
      const insert = (runId: string, key: string) =>
        sql(
          `insert into factory.evidence (id, node_id, run_id, kind, ref, payload, recorded_by, recorded_at, ingest_key)
         values (gen_random_uuid(), '${ID.node}', ${runId}, 'failure_count', 'f', '{"cause": "report_refused"}', 'runner', ${AT}, ${key});`,
          "factory_runner",
        );
      expectRejected(
        insert("null", "'runner:failure_count:report_refused:run-0'"),
        /evidence_failure_count_run/,
      );
      const ok = insert(`'${ID.run}'`, "'runner:failure_count:report_refused:run-1'");
      expect(ok.ok, ok.err).toBe(true);
      expectRejected(
        insert(`'${ID.run}'`, "'runner:failure_count:report_refused:run-1'"),
        /unique/,
      );
      for (const role of ["factory_api", "factory_ingest"]) {
        expectRejected(
          sql(
            `insert into factory.evidence (id, node_id, run_id, kind, ref, recorded_by, recorded_at, ingest_key)
         values (gen_random_uuid(), '${ID.node}', '${ID.run}', 'failure_count', 'f', 'developer', ${AT}, 'runner:failure_count:x:${role}');`,
            role,
          ),
          /row-level security/,
        );
      }
    });

    it("keeps a question topic only on a Council run, in the topic key's shape (migration 0014, D-228)", () => {
      const insert = (bot: string, topic: string) =>
        sql(
          `insert into factory.runs (id, project_id, node_id, bot, runtime, model, bot_version, started_at, budget,
             ${ROUTE_COLUMNS}, question_topic)
           values (gen_random_uuid(), '${ID.project}', '${ID.node}', '${bot}', 'claude_api', 'model-a', 'v1', ${AT}, '{}',
             ${ROUTE_VALUES}, ${topic});`,
          "factory_runner",
        );
      const ok = insert("council", `'escalation:${ID.node}'`);
      expect(ok.ok, ok.err).toBe(true);
      const reversal = insert("council", `'decision-reversed:${ID.decision}'`);
      expect(reversal.ok, reversal.err).toBe(true);
      expect(insert("developer", "null").ok).toBe(true);
      expectRejected(
        insert("developer", `'escalation:${ID.node}'`),
        /runs_question_topic_council/,
      );
      expectRejected(
        insert("council", "'escalation:not an id'"),
        /question_topic_check/,
      );
    });

    it("seeds the staging deploy wait at one hour (migration 0012, D-225)", () => {
      const value = sql(
        "select value::text from factory.settings where key = 'staging_deploy_attention_after_minutes';",
      );
      expect(value.out).toBe("60");
    });

    it("allows one QA verdict per run, and only with a run", () => {
      const verdict = (id: string) =>
        `insert into factory.evidence (id, node_id, run_id, kind, ref, commit_sha, recorded_by, recorded_at)
       values (gen_random_uuid(), '${ID.node}', ${id}, 'qa_verdict', 'v', '${SHA}', 'qa', ${AT});`;
      expectRejected(sql(verdict("null"), "factory_runner"), /check constraint/);
      expectRejected(
        sql(verdict(`'${ID.run}'`) + verdict(`'${ID.run}'`), "factory_runner"),
        /evidence_one_verdict_per_run/,
      );
    });

    it("lets the API role write only agent evidence kinds (essential 6)", () => {
      const write = (kind: string, sha: string) =>
        sql(
          `insert into factory.evidence (id, node_id, kind, ref, commit_sha, recorded_by, recorded_at)
         values (gen_random_uuid(), '${ID.node}', '${kind}', 'x', ${sha}, 'developer', ${AT});`,
          "factory_api",
        );
      expectRejected(write("ci_run", `'${SHA}'`), /row-level security/);
      expectRejected(write("preview_check", `'${SHA}'`), /row-level security/);
      const ok = write("agent_report", "null");
      expect(ok.ok, ok.err).toBe(true);
    });

    it("does not let the API role move a node or read run budgets it has no grant for", () => {
      expectRejected(
        sql(
          `update factory.nodes set state = 'done' where id = '${ID.node}';`,
          "factory_api",
        ),
        /permission denied/,
      );
      expectRejected(
        sql(
          "insert into factory.transitions select * from factory.transitions limit 0;",
          "factory_api",
        ),
        /permission denied/,
      );
    });

    it("lets the API role read transitions and nothing more on them (migration 0032, D-470)", () => {
      // The grant: select only, for the API's role only.
      const privileges = sql(
        `select string_agg(p || '=' || has_table_privilege('factory_api', 'factory.transitions', p), ','
           order by p)
         from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p;`,
      );
      expect(privileges.ok, privileges.err).toBe(true);
      expect(privileges.out).toBe(
        "DELETE=false,INSERT=false,REFERENCES=false,SELECT=true,TRIGGER=false,TRUNCATE=false,UPDATE=false",
      );
      // The policy mirrors the role's other `api_read` policies exactly: select, every row.
      const policies = sql(
        `select string_agg(tablename || ':' || cmd || ':' || array_to_string(roles, '+') || ':' || qual,
           ',' order by tablename)
         from pg_policies
         where schemaname = 'factory' and policyname = 'api_read'
           and tablename in ('transitions', 'nodes', 'evidence', 'runs');`,
      );
      expect(policies.ok, policies.err).toBe(true);
      expect(policies.out).toBe(
        [
          "evidence:SELECT:factory_api:true",
          "nodes:SELECT:factory_api:true",
          "runs:SELECT:factory_api:true",
          "transitions:SELECT:factory_api:true",
        ].join(","),
      );
      expect(
        sql(
          "select count(*) from pg_policies where schemaname = 'factory' and tablename = 'transitions' and 'factory_api' = any(roles);",
        ).out,
      ).toBe("1");
      // It reads the fixture's move, and still cannot write, change or remove one.
      const read = sql(
        `select from_state || '>' || to_state from factory.transitions where id = '${ID.transition}';`,
        "factory_api",
      );
      expect(read.ok, read.err).toBe(true);
      expect(read.out).toBe("triage>ready_for_dev");
      for (const statement of [
        `insert into factory.transitions (id, node_id, from_state, to_state, trigger_kind, actor_kind, actor_id, guard_result, spec_version, mode, at)
           values (gen_random_uuid(), '${ID.node}', 'ready_for_dev', 'done', 'bot_report', 'bot', 'developer', '[]', '${SHA}', 'applied', ${AT});`,
        `update factory.transitions set reason = 'x' where id = '${ID.transition}';`,
        `delete from factory.transitions where id = '${ID.transition}';`,
        "truncate factory.transitions;",
      ]) {
        expectRejected(sql(statement, "factory_api"), /permission denied/);
      }
      // The receiver's role gains nothing.
      expectRejected(
        sql("select count(*) from factory.transitions;", "factory_ingest"),
        /permission denied/,
      );
    });

    it("keeps one open gate request per topic", () => {
      const open = (id: string) =>
        `insert into factory.gate_requests (id, project_id, topic_key, kind, owner, blocking, status, created_at)
       values ('${id}', '${ID.project}', 'spend:windmill', 'spend', 'didi', true, 'open', ${AT});`;
      expectRejected(
        sql(
          open("00000000-0000-4000-8000-0000000000c1") +
            open("00000000-0000-4000-8000-0000000000c2"),
          "factory_runner",
        ),
        /gate_requests_one_open_per_topic/,
      );
    });

    it("lets a newer gate request supersede the open one, checking the reference at commit (migration 0016, O-88)", () => {
      const [older, newer] = [
        "00000000-0000-4000-8000-0000000000d1",
        "00000000-0000-4000-8000-0000000000d2",
      ];
      const open = (id: string) =>
        `insert into factory.gate_requests (id, project_id, topic_key, kind, owner, blocking, status, created_at)
       values ('${id}', '${ID.project}', 'scope:supersede', 'scope', 'didi', true, 'open', ${AT});`;
      const supersede = (by: string) =>
        `update factory.gate_requests set status = 'superseded', superseded_by = '${by}'
       where id = '${older}' and status = 'open';`;
      const first = sql(open(older), "factory_runner");
      expect(first.ok, first.err).toBe(true);
      // A reference to a request no transaction inserts still fails, at commit.
      expectRejected(
        sql(supersede("00000000-0000-4000-8000-0000000000d9"), "factory_runner"),
        /gate_requests_superseded_by_fkey/,
      );
      // The library's order: close the open one naming the newer, then insert the newer.
      const both = sql(supersede(newer) + open(newer), "factory_runner");
      expect(both.ok, both.err).toBe(true);
      const statuses = sql(
        `select string_agg(status, ',' order by id) from factory.gate_requests
       where topic_key = 'scope:supersede';`,
      );
      expect(statuses.out).toBe("superseded,open");
    });

    it("rejects self edges", () => {
      expectRejected(
        sql(
          `insert into factory.edges (id, from_node, to_node, type, created_at)
         values (gen_random_uuid(), '${ID.node}', '${ID.node}', 'blocks', ${AT});`,
          "factory_runner",
        ),
        /check constraint/,
      );
    });

    it("accepts the reworks edge type and refuses an unknown one (migration 0015, D-233)", () => {
      const insert = (type: string) =>
        sql(
          `insert into factory.edges (id, from_node, to_node, type, created_at)
         values (gen_random_uuid(), '${ID.node2}', '${ID.node}', '${type}', ${AT});`,
          "factory_runner",
        );
      const ok = insert("reworks");
      expect(ok.ok, ok.err).toBe(true);
      expectRejected(insert("undoes"), /edges_type_check/);
    });

    it("derives a decision's status from its events, and allows one event per decision", () => {
      const status = sql(
        `select status || '|' || replaced_by_id from factory.decisions_current where id = '${ID.decision}';`,
        "factory_api",
      );
      expect(status.ok, status.err).toBe(true);
      expect(status.out).toBe(`superseded|${ID.decision2}`);
      expectRejected(
        sql(
          `insert into factory.decision_events (id, decision_id, kind, recorded_by, recorded_at)
         values (gen_random_uuid(), '${ID.decision}', 'reversed', 'runner', ${AT});`,
          "factory_runner",
        ),
        /duplicate key/,
      );
    });

    it("gives Supabase's anon role no access to the factory schema", () => {
      expectRejected(sql("select * from factory.nodes;", "anon"), /permission denied/);
    });

    it("keeps decision-point confidence between 0 and 1", () => {
      expectRejected(
        sql(
          `insert into factory.decision_point_records (id, project_id, decision_point, decider_id, input_hash, output, confidence, recorded_at)
         values (gen_random_uuid(), '${ID.project}', 'severity', 'rule-v1', '${"c".repeat(64)}', '{}', 1.5, ${AT});`,
          "factory_runner",
        ),
        /check constraint/,
      );
    });

    it("keeps the route columns well formed: tiers, task type, and counts of at least 0 (migration 0005)", () => {
      const set = (fields: string) =>
        sql(
          `update factory.runs set ${fields} where id = '${ID.run}';`,
          "factory_runner",
        );
      for (const bad of [
        "service_tier_requested = 'turbo'",
        "service_tier_requested = null",
        "service_tier_served = 'cheap'",
        "task_type = 'Developer Code'",
        "provider = 'Anthropic Inc'",
        "model_family = ''",
        "routing_policy_version = ''",
        "model_catalog_version = null",
        "capacity_retries = -1",
        "capacity_wait_seconds = -1",
        "first_token_ms = -1",
        "reported_cost_usd = -0.01",
      ]) {
        expectRejected(set(bad), /check constraint|not-null constraint/);
      }
      const ok = sql(
        `update factory.runs set service_tier_requested = 'flex', service_tier_served = 'mixed', capacity_retries = 2,
           capacity_wait_seconds = 90, first_token_ms = 0, reported_cost_usd = 0.5 where id = '${ID.run}'
         returning service_tier_served;`,
        "factory_runner",
      );
      expect(ok.ok, ok.err).toBe(true);
      expect(ok.out).toBe("mixed");
    });

    it("refuses a run without a route (migration 0005)", () => {
      expectRejected(
        sql(
          `insert into factory.runs (id, project_id, bot, runtime, model, bot_version, started_at, budget)
           values (gen_random_uuid(), '${ID.project}', 'developer', 'claude_code', 'model-a', 'v1', ${AT}, '{}');`,
          "factory_runner",
        ),
        /not-null constraint/,
      );
    });
  },
);

describe.skipIf(!adminUrl)(
  "migration 0005 on a table that already holds runs (database integration, ADR 0114)",
  () => {
    const name = `foreman_route_migration_test_${process.pid}`;
    let url = "";
    beforeAll(() => {
      url = createTestDatabase(name);
    });
    afterAll(() => dropTestDatabase(name));

    it("stops with a named reason and changes nothing, rather than inventing routes", () => {
      const dir = "db/migrations";
      const files = readdirSync(dir)
        .filter((f) => f.endsWith(".sql"))
        .sort();
      const route = files.indexOf("0005_run_route.sql");
      expect(route).toBeGreaterThan(0);
      for (const file of files.slice(0, route)) {
        const applied = psql(url, readFileSync(join(dir, file), "utf8"));
        expect(applied.ok, `${file}: ${applied.err}`).toBe(true);
      }
      const seeded = psql(
        url,
        `insert into factory.projects (id, slug, name, repo, created_at)
           values ('${ID.project}', 'rehearsal', 'Rehearsal', 'didi-build/rehearsal', ${AT});
         insert into factory.runs (id, project_id, bot, runtime, model, bot_version, started_at, budget)
           values ('${ID.run}', '${ID.project}', 'developer', 'claude_code', 'model-a', 'v1', ${AT}, '{}');`,
      );
      expect(seeded.ok, seeded.err).toBe(true);
      const migrated = psql(url, readFileSync(join(dir, files[route] ?? ""), "utf8"));
      expect(migrated.ok).toBe(false);
      expect(migrated.err).toMatch(/0005 needs an empty factory\.runs/);
      const unchanged = psql(
        url,
        "select count(*) from information_schema.columns where table_schema = 'factory' and table_name = 'runs' and column_name = 'task_type';",
      );
      expect(unchanged.out).toBe("0");
      const settings = psql(
        url,
        "select count(*) from factory.settings where key like 'model_%';",
      );
      expect(settings.out).toBe("0");
    });
  },
);

describe.skipIf(!adminUrl)(
  "migration 0028 on a table that already holds projects (database integration, O-161)",
  () => {
    const name = `foreman_deploy_target_migration_test_${process.pid}`;
    let url = "";
    beforeAll(() => {
      url = createTestDatabase(name);
    });
    afterAll(() => dropTestDatabase(name));

    it("gives each existing project the Cloudflare target and changes nothing else", () => {
      const dir = "db/migrations";
      const files = readdirSync(dir)
        .filter((f) => f.endsWith(".sql"))
        .sort();
      const target = files.indexOf("0028_project_deploy_target.sql");
      expect(target).toBeGreaterThan(0);
      for (const file of files.slice(0, target)) {
        const applied = psql(url, readFileSync(join(dir, file), "utf8"));
        expect(applied.ok, `${file}: ${applied.err}`).toBe(true);
      }
      const seeded = psql(
        url,
        `insert into factory.projects (id, slug, name, repo, staging_url, created_at)
           values ('${ID.project}', 'rehearsal', 'rehearsal', 'didi-build/rehearsal',
             'https://rehearsal.didi.build', ${AT});`,
      );
      expect(seeded.ok, seeded.err).toBe(true);
      const migrated = psql(url, readFileSync(join(dir, files[target] ?? ""), "utf8"));
      expect(migrated.ok, migrated.err).toBe(true);
      expect(
        psql(
          url,
          "select slug || ' ' || name || ' ' || staging_url || ' ' || deploy_target from factory.projects;",
        ).out,
      ).toBe("rehearsal rehearsal https://rehearsal.didi.build cloudflare");
    });
  },
);

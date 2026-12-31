// The app service's reads and its sessions (ADR 0126), for a connection in the factory_app role
// (migrations 0046 to 0049). Every read names its columns, since the role may read no others, and has a
// limit, so an answer does not grow with Foreman's history.
import {
  appAnswerProblem,
  type AppAnswer,
  type AppAnswers,
} from "../../core/app-answers.ts";
import type { ClosureChange } from "../../core/closures.ts";
import type { SettingChange } from "../../core/app-settings.ts";
import type pg from "pg";

import {
  firstCostDay,
  type AppCostRow,
  type AppDeliveryRow,
  type AppInsightRecords,
  type AppMoveRow,
  type AppReportRow,
  type AppRunRow,
  type AppScanRow,
} from "../../core/app-insights.ts";
import { TIME_ZONE, torontoDay } from "../../core/toronto-day.ts";
import {
  MODEL_TEST_DAYS,
  PASSED_TO,
  SENT_BACK_TO,
  firstTeamDay,
  type AppModelInUse,
  type AppModelTest,
  type AppReviewRow,
  type AppTeamRecords,
  type AppTeamRunRow,
} from "../../core/app-team.ts";
import {
  firstUsageDay,
  type AppBillDay,
  type AppHostingBill,
  type AppServerUse,
  type AppCountedUse,
} from "../../core/app-usage.ts";
import {
  APP_SETTING_KEYS,
  isEscalated,
  type AppEdge,
  type AppNode,
  type AppProject,
  type AppRecords,
  type AppRequest,
  type AppRunGroup,
} from "../../core/app-workspace.ts";
import type { AskedRequest } from "../../core/app-request-card.ts";
import { firstServerDay, HOSTING_PROVIDER } from "../../core/hosting.ts";
import { EVAL_TASK_TYPES } from "../../core/model-eval.ts";
import { BILLED_PROVIDER } from "../../core/model-bills.ts";
import type { Json, ProjectHealth } from "../../core/store.ts";
import { INFRA_TASK_TYPE } from "../../core/task-types.ts";
import { readClosures } from "./closures.ts";
import { MAX_THREADS, readChats } from "./chat-store.ts";

/** The newest pieces of work the app shows. */
const MAX_IDEAS = 300;
/** Items and their requests are bounded by the ideas; these only stop a runaway answer. */
const MAX_ITEMS = 3000;
const MAX_REQUESTS = 300;
/** The newest of each kind in the developer log, so a burst of one kind hides no other. */
const MAX_LOG_ROWS = 40;
/** The daily checks read, newest first: a month of them, with room for ones started by hand. */
const MAX_REPORTS = 45;

export interface AppPasskey {
  /** The credential's id, as WebAuthn sends it. */
  id: string;
  publicKey: Uint8Array;
  counter: number;
  transports: string[];
  /** What Didi called the device. */
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

export interface AppSession {
  tokenHash: string;
  signedInWith: "google" | "passkey";
  /** The passkey it was started with, or that was registered in it. */
  passkeyId: string | null;
  createdAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
}

export type AnswerKept =
  | { kept: "added" | "repeated" }
  /** Another answer is on its way, or the request is no longer open. */
  | { kept: "closed" }
  /** The answer breaks one of the rules, named in fixed text. */
  | { kept: "refused"; problem: string };

export interface AppStore {
  /** Everything the app shows at `now`, which sets the days of costs. */
  readRecords(now: Date): Promise<AppRecords>;
  /** Changes a setting. False for a project that does not exist. */
  changeSetting(change: SettingChange): Promise<boolean>;
  /** Gives a tested job another model (D-667). False when the job may not use it. */
  useModel(change: AppModelInUse): Promise<boolean>;
  /** Keeps Didi's answer to an open request for the runner to take (ADR 0131). */
  addAnswer(answer: AppAnswer, at: Date): Promise<AnswerKept>;
  /**
   * Closes or reopens a plan, or archives or restores a project (ADR 0134). A mark that already
   * stands stays as it is. False when there is no such plan or project.
   */
  addClosure(change: ClosureChange, at: Date): Promise<boolean>;
  createSession(session: AppSession): Promise<void>;
  /** The session, unless it was ended. Its times are for the caller to judge. */
  findSession(tokenHash: string): Promise<AppSession | null>;
  touchSession(tokenHash: string, at: Date): Promise<void>;
  endSession(tokenHash: string, at: Date): Promise<void>;
  setSessionPasskey(tokenHash: string, passkeyId: string): Promise<void>;
  addPasskey(passkey: Omit<AppPasskey, "lastUsedAt">): Promise<void>;
  /** The passkey, unless it was removed. */
  findPasskey(id: string): Promise<AppPasskey | null>;
  /** The passkeys that were not removed, oldest first. */
  listPasskeys(): Promise<AppPasskey[]>;
  usePasskey(id: string, counter: number, at: Date): Promise<void>;
  /** Removes the passkey and ends its sessions, together. */
  removePasskey(id: string, at: Date): Promise<void>;
}

type NodeRow = Omit<AppNode, "escalatedFrom">;

/** A run's role, or `developer:infra` for Platform's work (./../../core/app-personas.ts). */
const RUN_ROLE = `case when task_type = '${INFRA_TASK_TYPE}' then task_type else bot end`;

type ReadRows = <T>(sql: string, values?: unknown[]) => Promise<T[]>;

async function readInsights(rows: ReadRows, now: Date): Promise<AppInsightRecords> {
  return {
    costs: await rows<AppCostRow>(
      `select to_char(at at time zone $1, 'YYYY-MM-DD') as day, project_id as "projectId", bot,
              sum(cost_usd)::float8 as usd
       from (
         select ended_at as at, project_id, ${RUN_ROLE} as bot, cost_usd from factory.runs
         where ended_at is not null and cost_usd is not null
           and coalesce(ended_at, started_at) >= ($2::date)::timestamp at time zone $1
         union all
         select c.at, chats.project_id, c.persona, c.cost_usd
         from factory.chat_calls c join factory.chats on chats.id = c.chat_id
         where c.at >= ($2::date)::timestamp at time zone $1
       ) spent
       group by 1, 2, 3 order by 1, 2, 3`,
      [TIME_ZONE, firstCostDay(torontoDay(now))],
    ),
    reports: await rows<AppReportRow>(
      `select made_at as "madeAt", moved_forward as "movedForward",
              waiting_for_didi as "waitingForDidi",
              blocking_for_didi as "blockingForDidi",
              longest_wait_minutes as "longestWaitMinutes", spent_usd::float8 as "spentUsd", scans,
              scans_failed as "scansFailed", scan_findings as "scanFindings",
              scan_new_ideas as "scanNewIdeas"
       from factory.daily_checks order by made_at desc limit $1`,
      [MAX_REPORTS],
    ),
    usage: {
      counted: await rows<AppCountedUse>(
        `select to_char(at at time zone $1, 'YYYY-MM-DD') as day, model,
                project_id as "projectId", is_model_test as "isModelTest",
                coalesce(sum(usd), 0)::float8 as usd,
                coalesce(sum(requests), 0)::float8 as requests,
                sum(uncached + cached + written)::float8 as "inputTokens",
                sum(cached)::float8 as "cachedTokens", sum(output)::float8 as "outputTokens"
         from (
           select at, model, project_id, is_model_test, usd, requests,
                  coalesce((tokens ->> 'uncachedInput')::numeric, 0) as uncached,
                  coalesce((tokens ->> 'cachedInput')::numeric, 0) as cached,
                  coalesce((tokens ->> 'cacheWriteInput')::numeric, 0) as written,
                  coalesce((tokens ->> 'output')::numeric, 0) as output
           from (
             select ended_at as at, model, project_id, false as is_model_test, cost_usd as usd,
                    turns as requests, tokens
             from factory.runs where ended_at is not null
             union all
             select c.at, c.model, chats.project_id, false, c.cost_usd, c.requests, c.tokens
             from factory.chat_calls c join factory.chats on chats.id = c.chat_id
             union all
             select recorded_at, model, null, true, cost_usd, turns, tokens
             from factory.model_eval_results
           ) calls
           where at >= ($2::date)::timestamp at time zone $1
         ) used
         group by 1, 2, 3, 4 having sum(usd) > 0 or sum(requests) > 0 order by 1, 2, 3, 4`,
        [TIME_ZONE, firstUsageDay(torontoDay(now))],
      ),
      deepInfraDays: await rows<AppBillDay>(
        `select to_char(day, 'YYYY-MM-DD') as day, models from factory.model_bill_days
         where provider = $1 and day >= $2 order by day`,
        [BILLED_PROVIDER, firstUsageDay(torontoDay(now))],
      ),
      hostingBills: await rows<AppHostingBill>(
        `select month, usd::float8 as usd, tax_usd::float8 as "taxUsd",
                billed_through as "billedThrough"
         from factory.hosting_bills where provider = $1 order by month desc limit 2`,
        [HOSTING_PROVIDER],
      ),
      serverUse: await rows<AppServerUse>(
        `select server, jsonb_agg(step order by step ->> 'at') as steps
         from factory.server_use_days, jsonb_array_elements(steps) as step
         where day >= $1 group by server order by server`,
        [firstServerDay(torontoDay(now))],
      ),
    },
    team: {
      reviews: await rows<AppReviewRow>(
        `select to_char(at at time zone $1, 'YYYY-MM-DD') as day,
                (count(*) filter (where to_state = $3))::int as passed,
                (count(*) filter (where to_state <> $3))::int as "sentBack"
         from factory.transitions
         where from_state = 'in_qa_review' and mode = 'applied'
           and (to_state = $3 or to_state = any($4))
           and at >= ($2::date)::timestamp at time zone $1
         group by 1 order by 1`,
        [TIME_ZONE, firstTeamDay(torontoDay(now)), PASSED_TO, SENT_BACK_TO],
      ),
      runs: await rows<AppTeamRunRow>(
        `select ${RUN_ROLE} as bot, model, (count(*) filter (where outcome = 'success'))::int as finished,
                count(*)::int as ended, coalesce(sum(cost_usd), 0)::float8 as usd
         from factory.runs
         where ended_at is not null and outcome <> 'cancelled'
           and coalesce(ended_at, started_at) >= ($2::date)::timestamp at time zone $1
         group by 1, 2 order by 1, 2`,
        [TIME_ZONE, firstTeamDay(torontoDay(now))],
      ),
      modelTest: await rows<AppModelTest>(
        `select model, (count(*) filter (where outcome = 'correct'))::int as correct,
                count(*)::int as total, sum(cost_usd)::float8 as usd
         from factory.model_eval_results
         where case_set = 'open' and not baseline and outcome <> 'skipped'
           and recorded_at > $1::timestamptz - make_interval(days => $2)
         group by model
         order by (count(*) filter (where outcome = 'correct'))::numeric / count(*) desc, usd, model`,
        [now, MODEL_TEST_DAYS],
      ),
      modelTestWeeks: await rows<AppTeamRecords["modelTestWeeks"][number]>(
        `select to_char(week_start, 'YYYY-MM-DD') as week,
                jsonb_agg(jsonb_build_object('job', role, 'model', model, 'baseline', baseline,
                  'correct', correct, 'total', total, 'usd', usd)
                  order by role, correct::numeric / total desc, usd, model) as results
         from (
           select j.week_start, r.role, r.model, r.baseline,
                  (count(*) filter (where r.outcome = 'correct'))::int as correct,
                  count(*)::int as total, sum(r.cost_usd)::float8 as usd
           from factory.model_eval_results r
           join factory.model_eval_jobs j on j.id = r.job_id
           where r.case_set = 'open' and r.outcome <> 'skipped' and j.week_start >= $1::date
           group by 1, 2, 3, 4
         ) tested
         group by week_start order by week_start`,
        [firstTeamDay(torontoDay(now))],
      ),
      modelsInUse: await rows<AppModelInUse>(
        `select job, model from (
           select job, value #>> array['taskTypes', task_type, 'candidates', '0', 'model'] as model
           from factory.settings,
                (values ('qa', $1), ('triage', $2), ('council', $3)) as tested (job, task_type)
           where key = 'model_routing_policy'
         ) used
         where model is not null order by job`,
        [EVAL_TASK_TYPES.qa, EVAL_TASK_TYPES.triage, EVAL_TASK_TYPES.council],
      ),
      modelChoices: await rows<AppModelInUse>(
        "select job, model from factory.app_model_choices() order by job, model",
      ),
    },
    latest: {
      runs: await rows<AppRunRow>(
        `select r.id, r.bot, r.model, r.started_at as "startedAt", r.ended_at as "endedAt",
                r.outcome, r.turns, r.minutes::float8 as minutes, r.cost_usd::float8 as "costUsd",
                n.title, p.slug as project
         from factory.runs r
         join factory.projects p on p.id = r.project_id
         left join factory.nodes n on n.id = r.node_id
         order by coalesce(r.ended_at, r.started_at) desc limit $1`,
        [MAX_LOG_ROWS],
      ),
      moves: await rows<AppMoveRow>(
        `select t.id, n.title, p.slug as project, t.from_state as "fromState",
                t.to_state as "toState", t.mode, t.at
         from factory.transitions t
         join factory.nodes n on n.id = t.node_id
         join factory.projects p on p.id = n.project_id
         order by t.at desc limit $1`,
        [MAX_LOG_ROWS],
      ),
      deliveries: await rows<AppDeliveryRow>(
        `select delivery_id as id, event_type as "eventType", repository, outcome, reason,
                received_at as at
         from factory.github_deliveries order by received_at desc limit $1`,
        [MAX_LOG_ROWS],
      ),
      scans: await rows<AppScanRow>(
        `select s.id, p.slug as project, s.outcome, s.commit_sha as "commitSha",
                s.recorded_at as at
         from factory.scans s join factory.projects p on p.id = s.project_id
         order by s.recorded_at desc limit $1`,
        [MAX_LOG_ROWS],
      ),
    },
  };
}

async function readAll(client: pg.PoolClient, now: Date): Promise<AppRecords> {
  const rows: ReadRows = async <T>(sql: string, values: unknown[] = []) =>
    (await client.query(sql, values)).rows as T[];

  const chats = await readChats(client);
  const projects = await rows<AppProject>(
    `select id, name, slug, deploy_target as "deployTarget", object_storage as "objectStorage"
     from factory.projects order by name, id`,
  );
  // An idea, or an item that no idea was split into and that reworks no other item.
  const nodes = await rows<NodeRow>(
    `with ideas as (
       (select id from factory.nodes where type = 'idea' and state not in ('rejected', 'parked')
        order by created_at desc, id limit $1)
       union
       -- What became of each thread shown, even when its idea is old or was cancelled.
       select n.id from factory.nodes n join factory.chat_builds b on b.chat_id = n.id::text
       where b.chat_id in (select id from factory.chats order by created_at desc, id limit $3)
       union
       -- What a plan waits for, however old it is or how it ended (ADR 0135).
       select id from factory.nodes where id::text = any($4)
     ), related as (
       select id from ideas
       union
       select to_node from factory.edges where type = 'split_into' and from_node in (select id from ideas)
     ), wanted as (
       select id from related
       union
       select from_node from factory.edges where type = 'reworks' and to_node in (select id from related)
       union
       select n.id from factory.nodes n where n.type = 'work_item' and n.state <> 'cancelled'
         and not exists (select from factory.edges e
           where (e.type = 'split_into' and e.to_node = n.id) or (e.type = 'reworks' and e.from_node = n.id))
     )
     select id, project_id as "projectId", type, track, state, title, created_at as "createdAt"
     from factory.nodes where id in (select id from wanted)
     order by created_at desc, id limit $2`,
    [
      MAX_IDEAS,
      MAX_ITEMS,
      MAX_THREADS + 1,
      chats.flatMap(({ plan }) => plan.draft?.waitsOn ?? []),
    ],
  );
  const ids = nodes.map(({ id }) => id);
  const edges = await rows<AppEdge>(
    `select from_node as "fromNode", to_node as "toNode", type
     from factory.edges where from_node = any($1) and to_node = any($1)`,
    [ids],
  );
  const escalated = nodes.filter(({ state }) => isEscalated(state)).map(({ id }) => id);
  const escalations = await rows<{ nodeId: string; fromState: string }>(
    `select distinct on (node_id) node_id as "nodeId", from_state as "fromState"
     from factory.transitions
     where node_id = any($1) and mode = 'applied'
       and to_state in ('escalated_to_council', 'escalated_to_didi')
       and from_state not in ('escalated_to_council', 'escalated_to_didi')
     order by node_id, at desc`,
    [escalated],
  );
  const runs = await rows<AppRunGroup>(
    `select node_id as "nodeId", ${RUN_ROLE} as bot, min(started_at) as "firstStartedAt",
            bool_or(ended_at is null) as active
     from factory.runs where node_id = any($1) group by 1, 2`,
    [ids],
  );
  const requests = await rows<AppRequest>(
    `select g.id, g.project_id as "projectId", g.node_id as "nodeId", g.kind,
            g.topic_key as "topicKey", g.payload,
            g.created_at as "createdAt", a.gate_request_id is not null as answered
     from factory.gate_requests g
     left join factory.app_answers a on a.gate_request_id = g.id
     where g.owner = 'didi' and g.status = 'open'
     order by g.created_at, g.id limit $1`,
    [MAX_REQUESTS],
  );
  const settings = await rows<{ key: string; value: Json }>(
    "select key, value from factory.settings where key = any($1)",
    [APP_SETTING_KEYS],
  );

  const escalatedFrom = new Map(
    escalations.map(({ nodeId, fromState }) => [nodeId, fromState]),
  );
  return {
    projects,
    nodes: nodes.map((node) => ({
      ...node,
      escalatedFrom: escalatedFrom.get(node.id) ?? null,
    })),
    edges,
    requests,
    runs,
    settings: Object.fromEntries(settings.map(({ key, value }) => [key, value])),
    insights: await readInsights(rows, now),
    chats,
    closures: await readClosures(rows),
    health: await rows<ProjectHealth>(
      `select project_id as "projectId", main_passes as "mainPasses",
              pull_requests as "pullRequests", security_holes as "securityHoles",
              code_findings as "codeFindings", read_at as "readAt"
       from factory.project_health`,
    ),
  };
}

const PASSKEY_COLUMNS = `id, public_key as "publicKey", counter::float8 as counter, transports, name,
  created_at as "createdAt", last_used_at as "lastUsedAt"`;

export function createAppStore(pool: pg.Pool): AppStore {
  return {
    async changeSetting({ key, value }) {
      const { rows } = await pool.query<{ known: boolean }>(
        "select factory.app_change_setting($1, $2) as known",
        [key, JSON.stringify(value)],
      );
      return rows[0]!.known;
    },

    async useModel({ job, model }) {
      const { rows } = await pool.query<{ taken: boolean }>(
        "select factory.app_use_model($1, $2) as taken",
        [job, model],
      );
      return rows[0]!.taken;
    },

    async addAnswer(answer, at) {
      const { requestId, choice, options, words } = answer;
      const { rows: open } = await pool.query<AskedRequest>(
        `select kind, payload, topic_key as "topicKey" from factory.gate_requests
         where id = $1 and owner = 'didi' and status = 'open'`,
        [requestId],
      );
      const problem = open[0] === undefined ? null : appAnswerProblem(open[0], answer);
      if (problem !== null) return { kept: "refused", problem };
      if (open[0] !== undefined) {
        const { rowCount } = await pool.query(
          `insert into factory.app_answers (gate_request_id, choice, options, words, at)
           values ($1, $2, $3, $4, $5) on conflict (gate_request_id) do nothing`,
          [requestId, choice, options, words, at],
        );
        if (rowCount === 1) return { kept: "added" };
      }
      // A second tap, or one sent again because its first reply was lost.
      const { rowCount: same } = await pool.query(
        `select from factory.app_answers
         where gate_request_id = $1 and choice = $2 and options = $3 and words = $4`,
        [requestId, choice, options, words],
      );
      return { kept: same === 1 ? "repeated" : "closed" };
    },

    async addClosure({ workId, projectId, mark, reason }, at) {
      const { rows: known } = await pool.query(
        workId === null
          ? "select from factory.projects where id::text = $1"
          : `select from factory.chats where id = $1 and project_id is not null
             union all
             select from factory.nodes n where n.id::text = $1
               and not exists (select from factory.edges e
                 where (e.type = 'split_into' and e.to_node = n.id)
                    or (e.type = 'reworks' and e.from_node = n.id))`,
        [workId ?? projectId],
      );
      if (known.length === 0) return false;
      await pool.query(
        `insert into factory.app_closures (work_id, project_id, mark, reason, at)
         select $1::text, $2::uuid, $3::text, $4::text, $5::timestamptz
         where $3 is distinct from coalesce(
           (select mark from factory.app_closures
            where work_id is not distinct from $1 and project_id is not distinct from $2
            order by id desc limit 1),
           'reopened')`,
        [workId, projectId, mark, reason, at],
      );
      return true;
    },

    // One snapshot, so an item and its request never disagree.
    async readRecords(now) {
      const client = await pool.connect();
      try {
        await client.query("begin isolation level repeatable read read only");
        const records = await readAll(client, now);
        await client.query("commit");
        client.release();
        return records;
      } catch (error) {
        // The connection may be in an unknown state, so it is closed and not reused.
        client.release(true);
        throw error;
      }
    },

    async createSession(session) {
      await pool.query(
        `insert into factory.app_sessions (token_hash, signed_in_with, passkey_id, created_at, last_used_at, expires_at)
         values ($1, $2, $3, $4, $5, $6)`,
        [
          session.tokenHash,
          session.signedInWith,
          session.passkeyId,
          session.createdAt,
          session.lastUsedAt,
          session.expiresAt,
        ],
      );
    },

    async findSession(tokenHash) {
      const { rows } = await pool.query(
        `select token_hash as "tokenHash", signed_in_with as "signedInWith",
                passkey_id as "passkeyId", created_at as "createdAt",
                last_used_at as "lastUsedAt", expires_at as "expiresAt"
         from factory.app_sessions where token_hash = $1 and ended_at is null`,
        [tokenHash],
      );
      return (rows[0] as AppSession | undefined) ?? null;
    },

    async touchSession(tokenHash, at) {
      await pool.query(
        "update factory.app_sessions set last_used_at = $2 where token_hash = $1",
        [tokenHash, at],
      );
    },

    async endSession(tokenHash, at) {
      await pool.query(
        "update factory.app_sessions set ended_at = $2 where token_hash = $1 and ended_at is null",
        [tokenHash, at],
      );
    },

    async setSessionPasskey(tokenHash, passkeyId) {
      await pool.query(
        "update factory.app_sessions set passkey_id = $2 where token_hash = $1",
        [tokenHash, passkeyId],
      );
    },

    async addPasskey({ id, publicKey, counter, transports, name, createdAt }) {
      await pool.query(
        `insert into factory.app_passkeys (id, public_key, counter, transports, name, created_at)
         values ($1, $2, $3, $4, $5, $6)`,
        [id, Buffer.from(publicKey), counter, transports, name, createdAt],
      );
    },

    async findPasskey(id) {
      const { rows } = await pool.query(
        `select ${PASSKEY_COLUMNS} from factory.app_passkeys where id = $1 and removed_at is null`,
        [id],
      );
      return (rows[0] as AppPasskey | undefined) ?? null;
    },

    async listPasskeys() {
      const { rows } = await pool.query(
        `select ${PASSKEY_COLUMNS} from factory.app_passkeys where removed_at is null
         order by created_at, id`,
      );
      return rows as AppPasskey[];
    },

    async usePasskey(id, counter, at) {
      await pool.query(
        "update factory.app_passkeys set counter = $2, last_used_at = $3 where id = $1",
        [id, counter, at],
      );
    },

    async removePasskey(id, at) {
      await pool.query(
        `with removed as (
           update factory.app_passkeys set removed_at = $2 where id = $1 and removed_at is null
         )
         update factory.app_sessions set ended_at = $2 where passkey_id = $1 and ended_at is null`,
        [id, at],
      );
    },
  };
}

/** The runner's side of Didi's answers (ADR 0131), for a connection in the factory_runner role. */
export function createAppAnswers(pool: pg.Pool): AppAnswers {
  return {
    async waiting() {
      const { rows } = await pool.query<AppAnswer>(
        `select a.gate_request_id as "requestId", a.choice, a.options, a.words
         from factory.app_answers a
         join factory.gate_requests g on g.id = a.gate_request_id
         where g.status = 'open' order by a.at, a.gate_request_id`,
      );
      return rows;
    },
  };
}

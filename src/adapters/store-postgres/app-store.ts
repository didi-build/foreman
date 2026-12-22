// The app service's reads and its sessions (ADR 0126), for a connection in the factory_app role
// (migration 0046). Every read names its columns, since the role may read no others, and has a
// limit, so an answer does not grow with Foreman's history.
import type pg from "pg";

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
import type { Json } from "../../core/store.ts";

/** The newest pieces of work the app shows. */
const MAX_IDEAS = 300;
/** Items and their requests are bounded by the ideas; these only stop a runaway answer. */
const MAX_ITEMS = 3000;
const MAX_REQUESTS = 300;

export interface AppSession {
  tokenHash: string;
  createdAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
}

export interface AppStore {
  readRecords(): Promise<AppRecords>;
  createSession(session: AppSession): Promise<void>;
  /** The session, unless it was ended. Its times are for the caller to judge. */
  findSession(tokenHash: string): Promise<AppSession | null>;
  touchSession(tokenHash: string, at: Date): Promise<void>;
  endSession(tokenHash: string, at: Date): Promise<void>;
}

type NodeRow = Omit<AppNode, "escalatedFrom">;

async function readAll(client: pg.PoolClient): Promise<AppRecords> {
  const rows = async <T>(sql: string, values: unknown[] = []): Promise<T[]> =>
    (await client.query(sql, values)).rows as T[];

  const projects = await rows<AppProject>(
    `select id, name, slug, deploy_target as "deployTarget", object_storage as "objectStorage"
     from factory.projects order by name, id`,
  );
  // An idea, or an item that no idea was split into and that reworks no other item.
  const nodes = await rows<NodeRow>(
    `with ideas as (
       select id from factory.nodes where type = 'idea' and state not in ('rejected', 'parked')
       order by created_at desc, id limit $1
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
    [MAX_IDEAS, MAX_ITEMS],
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
    `select node_id as "nodeId", bot, min(started_at) as "firstStartedAt",
            bool_or(ended_at is null) as active
     from factory.runs where node_id = any($1) group by node_id, bot`,
    [ids],
  );
  const requests = await rows<AppRequest>(
    `select id, project_id as "projectId", node_id as "nodeId", kind, created_at as "createdAt",
            case when jsonb_typeof(payload -> 'question') = 'string' then payload ->> 'question' end as question
     from factory.gate_requests where owner = 'didi' and status = 'open'
     order by created_at, id limit $1`,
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
  };
}

export function createAppStore(pool: pg.Pool): AppStore {
  return {
    // One snapshot, so an item and its request never disagree.
    async readRecords() {
      const client = await pool.connect();
      try {
        await client.query("begin isolation level repeatable read read only");
        const records = await readAll(client);
        await client.query("commit");
        client.release();
        return records;
      } catch (error) {
        // The connection may be in an unknown state, so it is closed and not reused.
        client.release(true);
        throw error;
      }
    },

    async createSession({ tokenHash, createdAt, lastUsedAt, expiresAt }) {
      await pool.query(
        `insert into factory.app_sessions (token_hash, signed_in_with, created_at, last_used_at, expires_at)
         values ($1, 'google', $2, $3, $4)`,
        [tokenHash, createdAt, lastUsedAt, expiresAt],
      );
    },

    async findSession(tokenHash) {
      const { rows } = await pool.query(
        `select token_hash as "tokenHash", created_at as "createdAt",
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
  };
}

// The new projects Didi tapped in the chat, and what the runner made of each (ADR 0139, migration
// 0066). The app's role adds the taps and the runner's role adds the events.
import type pg from "pg";

import type {
  ProjectEvent,
  ProjectProposal,
  ProjectTap,
} from "../../core/project-proposals.ts";
import type { ProjectTaps, TappedProject } from "../../core/project-taps.ts";

type Query = Pick<pg.PoolClient, "query">;

const NO_SITE = `not exists (select from factory.project_tap_events e
  where e.message_id = t.message_id and e.kind = 'site')`;
const NO_THREAD = `not exists (select from factory.chats c where c.id = t.message_id::text)`;

/** The taps that pass, the oldest first. */
export async function readProjectTaps(
  client: Query,
  where = "true",
): Promise<ProjectTap[]> {
  const { rows: taps } = await client.query<Pick<ProjectTap, "messageId" | "tries">>(
    `select message_id as "messageId", max(try) as tries from factory.project_taps t
     where ${where}
     group by message_id order by min(at), message_id`,
  );
  const { rows: events } = await client.query<ProjectEvent & { messageId: string }>(
    `select message_id as "messageId", try, kind, reason, at
     from factory.project_tap_events where message_id = any($1) order by seq`,
    [taps.map(({ messageId }) => messageId)],
  );
  return taps.map((tap) => ({
    ...tap,
    events: events.flatMap(({ messageId, ...event }) =>
      messageId === tap.messageId ? [event] : [],
    ),
  }));
}

async function withProposals(
  client: Query,
  taps: ProjectTap[],
): Promise<TappedProject[]> {
  const { rows } = await client.query<{ id: string; proposal: ProjectProposal }>(
    `select id, body->'card'->'proposal' as proposal
     from factory.chat_messages where id = any($1)`,
    [taps.map(({ messageId }) => messageId)],
  );
  const proposals = new Map(rows.map(({ id, proposal }) => [id, proposal]));
  return taps.map((tap) => ({ tap, proposal: proposals.get(tap.messageId)! }));
}

/** What the app's service follows: the taps whose site or whose thread is not there yet. */
export async function readFollowedTaps(client: Query): Promise<FollowedTap[]> {
  const taps = await readProjectTaps(client, `${NO_SITE} or ${NO_THREAD}`);
  const { rows } = await client.query<{ id: string }>(
    "select id from factory.chats where id = any($1)",
    [taps.map(({ messageId }) => messageId)],
  );
  const threads = new Set(rows.map(({ id }) => id));
  return taps.map((tap) => ({ tap, hasThread: threads.has(tap.messageId) }));
}

export interface FollowedTap {
  tap: ProjectTap;
  /** The first plan's thread is open. */
  hasThread: boolean;
}

/** The runner's side, for a connection in the factory_runner role. */
export function createProjectTaps(pool: pg.Pool): ProjectTaps {
  return {
    unfinished: async () => withProposals(pool, await readProjectTaps(pool, NO_SITE)),
    async add({ messageId, tries }, { kind, reason = null }, at) {
      await pool.query(
        `insert into factory.project_tap_events (message_id, try, kind, reason, at)
         values ($1, $2, $3, $4, $5)`,
        [messageId, tries, kind, reason, at],
      );
    },
    async begin({ messageId, tries }, at, aloneMs) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
          `project tap ${messageId}`,
        ]);
        const { rowCount } = await client.query(
          `insert into factory.project_tap_events (message_id, try, kind, at)
           select $1, $2, 'started', $3 where not exists (
             select from factory.project_tap_events where message_id = $1 and try = $2
               and (kind in ('set_up', 'stopped') or (kind = 'started' and at > $4)))`,
          [messageId, tries, at, new Date(at.getTime() - aloneMs)],
        );
        await client.query("commit");
        client.release();
        return rowCount === 1;
      } catch (error) {
        // The connection may be in an unknown state, so it is closed and not reused.
        client.release(true);
        throw error;
      }
    },
  };
}

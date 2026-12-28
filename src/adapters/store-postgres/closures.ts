// What Didi closed or archived in the app (ADR 0134, migration 0059), for the runner and the app's
// service alike.
import type { Closure } from "../../core/store.ts";

/** The newest mark of each plan and project, without the ones that were reopened. */
export function readClosures(
  rows: (sql: string) => Promise<unknown[]>,
): Promise<Closure[]> {
  return rows(
    `select work_id as "workId", project_id as "projectId", mark, reason, at
     from (
       select distinct on (work_id, project_id) id, work_id, project_id, mark, reason, at
       from factory.app_closures order by work_id, project_id, id desc
     ) newest
     where mark <> 'reopened' order by id`,
  ) as Promise<Closure[]>;
}

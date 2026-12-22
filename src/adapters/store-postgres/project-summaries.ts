// The newest summary of each project's code, for a connection in the runner's role (migration 0053,
// D-602). The app's chat reads it (./chat-store.ts).
import type pg from "pg";

import { storableText } from "../../core/storable-text.ts";

export interface ProjectSummaries {
  save(
    projectId: string,
    summary: { commitSha: string; text: string; at: Date },
  ): Promise<void>;
}

export const createProjectSummaries = (pool: pg.Pool): ProjectSummaries => ({
  async save(projectId, { commitSha, text, at }) {
    await pool.query(
      `insert into factory.project_summaries (project_id, commit_sha, summary, at)
       values ($1, $2, $3, $4)
       on conflict (project_id) do update
         set commit_sha = excluded.commit_sha, summary = excluded.summary, at = excluded.at`,
      [projectId, commitSha, storableText(text), at],
    );
  },
});

// Seam: database integration (D-643). .github/scripts/windmill-trim.sh with bash and the real psql
// against a real PostgreSQL that holds the columns it uses of Windmill 1.921.2's tables. A fake
// kubectl stands for the step into the database's container.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminUrl,
  createTestDatabase,
  dbRequired,
  dropTestDatabase,
} from "./database.ts";

const NAME = "foreman_windmill_trim_test";

describe.skipIf(!adminUrl && !dbRequired)("windmill-trim.sh", () => {
  const root = mkdtempSync(join(tmpdir(), "windmill-trim-"));
  let url: string;
  let client: pg.Client;

  const trim = () =>
    spawnSync(resolve(".github/scripts/windmill-trim.sh"), [], {
      encoding: "utf8",
      env: {
        PATH: `${root}:${process.env.PATH ?? ""}`,
        FAKE_DATABASE_URL: url,
      },
    });

  beforeAll(async () => {
    url = createTestDatabase(NAME);
    // Runs what comes after `--`, with the test's database in place of the container's user.
    writeFileSync(
      join(root, "kubectl"),
      [
        "#!/usr/bin/env bash",
        'while [ "$1" != "--" ]; do shift; done',
        '[ "$2 $3 $4 $5 $6" = "psql -X -At --username windmill" ] || exit 3',
        'exec psql -X -At --dbname="$FAKE_DATABASE_URL" "${@:7}"',
      ].join("\n"),
    );
    chmodSync(join(root, "kubectl"), 0o755);
    client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query(`
      create table script (
        workspace_id varchar(50), hash bigint, path varchar(255), content text not null,
        created_at timestamptz not null, archived boolean not null, deleted boolean not null
        default false, schema json, lock text, primary key (workspace_id, hash));
      create table v2_job (id uuid primary key, workspace_id varchar(50), runnable_id bigint);
      create table v2_job_queue (id uuid primary key);
      insert into script (workspace_id, hash, path, content, created_at, archived, schema, lock)
      select 'foreman', hash, path, 'code', now() - make_interval(days => age), archived, '{}', 'lock'
      from (values
        (1, 'old', 30, true), (2, 'recent', 13, true), (3, 'current', 300, false),
        (4, 'waiting', 30, true), (5, 'finished', 30, true)
      ) as v (hash, path, age, archived);
      insert into v2_job values
        ('00000000-0000-0000-0000-000000000004', 'foreman', 4),
        ('00000000-0000-0000-0000-000000000005', 'foreman', 5);
      insert into v2_job_queue values ('00000000-0000-0000-0000-000000000004');
    `);
  });

  afterAll(async () => {
    await client?.end();
    dropTestDatabase(NAME);
    rmSync(root, { recursive: true, force: true });
  });

  it("empties only versions replaced, older than 14 days and used by no job that still runs", async () => {
    const first = trim();
    expect(first.stderr).toBe("");
    expect(first.stdout).toContain("Old script versions emptied: 2.");
    const { rows } = await client.query<Record<string, unknown>>(
      "select path, content, lock, deleted, schema is null as bare from script order by hash",
    );
    const kept = { content: "code", lock: "lock", deleted: false, bare: false };
    const emptied = { content: "", lock: "", deleted: true, bare: true };
    expect(rows).toEqual([
      { path: "old", ...emptied },
      { path: "recent", ...kept },
      { path: "current", ...kept },
      { path: "waiting", ...kept },
      { path: "finished", ...emptied },
    ]);
    expect(trim().stdout).toContain("Old script versions emptied: 0.");
  });

  it("fails when the database refuses", async () => {
    await client.query("alter table script rename to script_away");
    expect(trim().status).not.toBe(0);
    await client.query("alter table script_away rename to script");
  });
});

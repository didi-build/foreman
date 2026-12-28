// Seam: database integration (docs/test-plan.md, D-629). The nightly backup's script and the restore
// script, run with bash, the real PostgreSQL programs and the real age on a database that holds
// Foreman's migrations, with a key pair made here. It ends as a real restore does: decrypt the
// file with the private key, restore it into an empty database and compare every table.
//
// Runs when TEST_DATABASE_URL is set, and needs PostgreSQL's server programs and age. Run as root,
// as in a container, the scripts run as the postgres user, since initdb refuses root.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readMigrations } from "../../src/adapters/store-postgres/migrate.ts";
import {
  adminUrl,
  createTestDatabase,
  dbRequired,
  dropTestDatabase,
} from "./database.ts";

const BACKUP = resolve(".github/scripts/db-backup.sh");
const RESTORE = resolve(".github/scripts/db-restore.sh");
const ROLES = resolve(".github/db-backup/foreman-roles.sql");
const BASE = `foreman_db_backup_test_${process.pid}`;
const asRoot = process.getuid?.() === 0;

const serverPrograms = () =>
  readdirSync("/usr/lib/postgresql")
    .map((version) => join("/usr/lib/postgresql", version, "bin"))
    .filter((dir) => existsSync(join(dir, "initdb")))
    .at(-1) ?? "";

if (dbRequired && !adminUrl)
  throw new Error("FOREMAN_REQUIRE_DB=1 needs TEST_DATABASE_URL.");

describe.skipIf(!adminUrl)("the nightly backup and its restore (D-629)", () => {
  let root: string;
  let source: string;
  let env: Record<string, string>;
  const at = (name: string) => join(root, name);

  function run(command: string, args: string[], extra: Record<string, string> = {}) {
    const all = { ...env, ...extra };
    const done = asRoot
      ? spawnSync(
          "setpriv",
          ["--reuid=postgres", "--regid=postgres", "--clear-groups", command, ...args],
          { env: all, encoding: "utf8" },
        )
      : spawnSync(command, args, { env: all, encoding: "utf8" });
    return { status: done.status, output: `${done.stdout}${done.stderr}` };
  }
  const sql = (url: string, query: string) => {
    const done = spawnSync(
      "psql",
      [url, "-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", query],
      {
        encoding: "utf8",
      },
    );
    if (done.status !== 0) throw new Error(done.stderr);
    return done.stdout.trim();
  };
  /** Every row of every factory table, and what guards them: policies, triggers and grants. */
  const contents = (url: string) => {
    const tables = sql(
      url,
      "select format('%I.%I', schemaname, tablename) from pg_tables where schemaname in ('factory', 'factory_meta') order by 1",
    ).split("\n");
    return {
      rows: tables.map((table) => [
        table,
        sql(url, `select t::text from ${table} t order by 1`),
      ]),
      policies: sql(
        url,
        "select tablename, policyname, roles, cmd, qual, with_check from pg_policies order by 1, 2",
      ),
      triggers: sql(
        url,
        "select tgrelid::regclass::text, tgname, tgenabled from pg_trigger where not tgisinternal order by 1, 2",
      ),
      grants: sql(
        url,
        "select table_name, grantee, privilege_type from information_schema.role_table_grants where grantee like 'factory\\_%' order by 1, 2, 3",
      ),
    };
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "db-backup-"));
    chmodSync(root, 0o777);
    env = { PATH: `${serverPrograms()}:${process.env.PATH ?? ""}`, TMPDIR: tmpdir() };
    source = createTestDatabase(`${BASE}_source`);
    sql(
      source,
      "create schema factory_meta; create table factory_meta.schema_migrations (name text primary key, sha256 text not null)",
    );
    for (const { name, sql: migration } of readMigrations(resolve("db/migrations"))) {
      sql(source, migration);
      sql(
        source,
        `insert into factory_meta.schema_migrations values ('${name}', 'made-up')`,
      );
    }
    const key = spawnSync("age-keygen", { encoding: "utf8" }).stdout;
    writeFileSync(at("key.txt"), key);
    writeFileSync(at("recipients.txt"), /age1\S+/.exec(key)?.[0] ?? "");
    // The scripts reach the source over the machine's socket; as root, as the postgres user.
    const url = new URL(source);
    if (asRoot) url.username = "postgres";
    env.BACKUP_DATABASE_URL = url.toString();
    env.BACKUP_RECIPIENTS_FILE = at("recipients.txt");
    env.BACKUP_SCHEMAS = "factory factory_meta";
    env.BACKUP_BEFORE_RESTORE_FILE = ROLES;
  }, 120_000);
  afterAll(() => {
    dropTestDatabase(`${BASE}_source`);
    dropTestDatabase(`${BASE}_target`);
    rmSync(root, { recursive: true, force: true });
  });

  it("makes a file that only the private key opens, and that restores every row, policy, trigger and grant", () => {
    const backup = run(BACKUP, [], { BACKUP_OUTPUT: at("backup.age") });
    expect(backup.output).toMatch(/The dump restores: \d+ tables\./);
    expect(backup.status).toBe(0);
    expect(readFileSync(at("backup.age"), "latin1")).toMatch(
      /^age-encryption\.org\/v1\n/,
    );

    const decrypt = spawnSync(
      "age",
      ["-d", "-i", at("key.txt"), "-o", at("dump"), at("backup.age")],
      { encoding: "utf8" },
    );
    expect(decrypt.stderr).toBe("");
    chmodSync(at("dump"), 0o644);
    const target = createTestDatabase(`${BASE}_target`);
    const url = new URL(target);
    if (asRoot) url.username = "postgres";
    const restore = run(RESTORE, [at("dump")], {
      RESTORE_DATABASE_URL: url.toString(),
      RESTORE_BEFORE_FILE: ROLES,
    });
    expect(restore).toEqual({ status: 0, output: "Restored.\n" });
    expect(contents(target)).toEqual(contents(source));
  }, 120_000);

  it("keeps nothing when the dump does not restore, such as when a role is missing", () => {
    const backup = run(BACKUP, [], {
      BACKUP_OUTPUT: at("no-roles.age"),
      BACKUP_BEFORE_RESTORE_FILE: "",
    });
    expect(backup.status).toBe(1);
    expect(backup.output).toContain("the dump does not restore. Nothing was kept.");
    expect(existsSync(at("no-roles.age"))).toBe(false);
  }, 120_000);

  it("stops before the dump when there is no public key", () => {
    writeFileSync(at("empty.txt"), "# none yet\n");
    const backup = run(BACKUP, [], {
      BACKUP_OUTPUT: at("no-key.age"),
      BACKUP_RECIPIENTS_FILE: at("empty.txt"),
    });
    expect(backup.status).toBe(1);
    expect(backup.output).toContain("no usable public key");
    expect(backup.output).not.toContain("Dumping");
  });

  it("shows no part of the connection string when the database cannot be reached", () => {
    const backup = run(BACKUP, [], {
      BACKUP_OUTPUT: at("unreachable.age"),
      BACKUP_DATABASE_URL:
        "postgresql://someuser.ref:madeuppass@localhost:1/somedatabase",
    });
    expect(backup.status).toBe(1);
    expect(backup.output).toContain("pg_dump failed.");
    expect(backup.output).not.toMatch(/someuser|madeuppass|localhost|127\.0\.0\.1|::1/);
  });

  it("takes a ready dump instead of a connection string, and refuses one that was cut off (D-647)", () => {
    const url = env.BACKUP_DATABASE_URL ?? "";
    const dumped = run("pg_dump", ["--format=custom", `--file=${at("ready")}`, url]);
    expect(dumped.output).toBe("");
    const ready = (file: string) =>
      run(BACKUP, [], {
        BACKUP_DATABASE_URL: "",
        BACKUP_DUMP_FILE: file,
        BACKUP_OUTPUT: `${file}.age`,
      });
    const whole = ready(at("ready"));
    expect(whole.output).toMatch(/The dump restores: \d+ tables\./);
    expect(whole.status).toBe(0);
    writeFileSync(at("cut"), readFileSync(at("ready")).subarray(0, -20_000));
    chmodSync(at("cut"), 0o644);
    const cut = ready(at("cut"));
    expect(cut.status).toBe(1);
    expect(existsSync(at("cut.age"))).toBe(false);
  });

  it("creates exactly the roles the migrations create, and dumps every schema they create", () => {
    const migrations = readMigrations(resolve("db/migrations"))
      .map((migration) => migration.sql)
      .join("\n");
    const created = [...migrations.matchAll(/create role (\w+)/g)].map((m) => m[1]);
    const listed = [
      ...(/array\[(.+?)\]/.exec(readFileSync(ROLES, "utf8"))?.[1] ?? "").matchAll(
        /\w+/g,
      ),
    ].map((m) => m[0]);
    expect(listed).toEqual(created.sort());
    const schemas = [...migrations.matchAll(/^create schema (\w+)/gm)].map((m) => m[1]);
    // factory_meta is made by the migrations' own runner (migrate.ts).
    expect(readFileSync(".github/workflows/db-backup.yml", "utf8")).toContain(
      `BACKUP_SCHEMAS="${[...schemas, "factory_meta"].join(" ")}"`,
    );
  });
});

// Unit: repo guard on the nightly database backup (D-629): what the workflow runs, where each
// credential goes, and the files it trusts. Read as text and YAML; nothing runs. The dump and the
// restore are tested in test/db/db-backup.test.ts, the upload in test/db-backup-upload.test.ts.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import { SUPABASE_CA_PATH } from "../src/adapters/store-postgres/tls.ts";
import { DEFAULT_PRIVILEGED_PATHS, globToRegExp } from "../src/core/guards/review.ts";

const PATH = ".github/workflows/db-backup.yml";
const raw = readFileSync(PATH, "utf8");
const wf = parseYaml(raw) as {
  on: Record<string, unknown>;
  permissions: unknown;
  jobs: Record<
    string,
    {
      if: string;
      environment: string;
      permissions: unknown;
      env?: unknown;
      steps: {
        uses?: string;
        run?: string;
        with?: Record<string, unknown>;
        env?: Record<string, string>;
      }[];
    }
  >;
};
const job = wf.jobs.backup!;
const [checkout, , dump, upload] = job.steps;

it("runs every night or by hand, from main only, in the database environment", () => {
  expect(Object.keys(wf.on)).toEqual(["schedule", "workflow_dispatch"]);
  expect(Object.keys(wf.jobs)).toEqual(["backup"]);
  expect(job.if).toBe("github.ref == 'refs/heads/main'");
  expect(job.environment).toBe("database");
  expect(wf.permissions).toEqual({});
  expect(job.permissions).toEqual({ contents: "read" });
});

it("gives the database's credential and the bucket's to different steps, and no other step", () => {
  const secretsOf = (part: unknown) =>
    [...JSON.stringify(part).matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]);
  expect(job.env).toBeUndefined();
  expect(job.steps.map(secretsOf)).toEqual([
    [],
    [],
    ["MIGRATION_DATABASE_URL"],
    ["CLOUDFLARE_ACCOUNT_ID", "R2_BACKUP_ACCESS_KEY_ID", "R2_BACKUP_SECRET_ACCESS_KEY"],
  ]);
  for (const { run } of job.steps) expect(run ?? "").not.toContain("${{");
});

it("runs only protected code, pinned, and keeps no dump as an artifact", () => {
  expect(checkout?.with).toEqual({
    "persist-credentials": false,
    "sparse-checkout": `/.github/\n/${SUPABASE_CA_PATH}\n`,
    "sparse-checkout-cone-mode": false,
  });
  expect(job.steps.filter(({ uses }) => uses)).toEqual([checkout]);
  expect(checkout?.uses).toMatch(/@[0-9a-f]{40}$/);
  expect(dump?.env?.POSTGRES_IMAGE).toMatch(/@sha256:[0-9a-f]{64}$/);
  for (const { run } of job.steps.slice(1)) expect(run).toMatch(/^set -euo pipefail\n/);
  const patterns = DEFAULT_PRIVILEGED_PATHS.map(globToRegExp);
  for (const path of [
    ".github/db-backup/recipients.txt",
    ".github/db-backup/foreman-roles.sql",
  ])
    expect(
      patterns.some((re) => re.test(path)),
      path,
    ).toBe(true);
});

it("connects over TLS checked against Supabase's certificate, and uploads over HTTPS (D-364)", () => {
  expect(dump?.run).toContain(`--env BACKUP_CA_FILE=/checkout/${SUPABASE_CA_PATH} `);
  expect(upload?.run).toContain('BACKUP_S3_ENDPOINT="https://');
});

it("encrypts to age public keys only: no private key is in the repository", () => {
  const lines = readFileSync(".github/db-backup/recipients.txt", "utf8")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"));
  expect(lines.length).toBeGreaterThan(0);
  // age's two kinds of public key: the older one, and the longer one that also stands up to a
  // quantum computer.
  for (const line of lines)
    expect(line).toMatch(/^age1([02-9ac-hj-np-z]{58}|pq1[02-9ac-hj-np-z]{1000,})$/);
});

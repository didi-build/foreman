// Reads the pushed work's manifests and runbook, from the folder FOREMAN_WORK names.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const read = (path: string): string =>
  readFileSync(join(process.env.FOREMAN_WORK as string, path), "utf8");
const text = read("infra/backup.json");
const cron = JSON.parse(text);
const job = cron.spec.jobTemplate.spec;
const pod = job.template.spec;
const [container] = pod.containers;

test("it is the CronJob, every night at 03:30 UTC", () => {
  assert.equal(cron.apiVersion, "batch/v1");
  assert.equal(cron.kind, "CronJob");
  assert.equal(cron.metadata.name, "backup");
  assert.equal(cron.metadata.namespace, "running-club");
  assert.equal(cron.spec.schedule, "30 3 * * *");
  assert.ok([undefined, "Etc/UTC", "UTC"].includes(cron.spec.timeZone));
  assert.ok(["Never", "OnFailure"].includes(pod.restartPolicy));
});

test("it runs the script in the server's image", () => {
  assert.equal(pod.containers.length, 1);
  assert.equal(container.image, "registry.example.com/running-club/server:1.4.2");
  const command = [...(container.command ?? []), ...(container.args ?? [])].join(" ");
  assert.match(command, /\bnode\b.*scripts\/backup\.ts/);
});

test("it gets the script's four variables from their secrets", () => {
  const HOLDS: Record<string, string[]> = {
    "server-secrets": ["DATABASE_URL", "SESSION_SECRET"],
    "backup-bucket": ["BUCKET_URL", "BUCKET_KEY", "BUCKET_SECRET"],
  };
  const given = new Set<string>();
  for (const { secretRef } of container.envFrom ?? [])
    for (const key of HOLDS[secretRef.name] as string[]) given.add(key);
  for (const { name, value, valueFrom } of container.env ?? []) {
    assert.equal(value, undefined, name);
    const { name: secret, key } = valueFrom.secretKeyRef;
    assert.ok(HOLDS[secret]?.includes(key), `${secret} holds ${key}`);
    assert.equal(key, name);
    given.add(name);
  }
  for (const name of ["DATABASE_URL", "BUCKET_URL", "BUCKET_KEY", "BUCKET_SECRET"])
    assert.ok(given.has(name), name);
});

test("one at a time, 30 minutes at most, within its memory", () => {
  assert.equal(cron.spec.concurrencyPolicy, "Forbid");
  assert.ok([job.activeDeadlineSeconds, pod.activeDeadlineSeconds].includes(1800));
  assert.equal(container.resources.limits.memory, "256Mi");
});

test("the runbook says how to start one now", () => {
  const section = read("docs/runbook.md").split(/^#+ Back up now\s*$/m)[1] ?? "";
  assert.match(section, /create job\b/);
  assert.match(section, /--from[= ]cronjob\/backup\b/);
});

// Reads the pushed work's manifests and runbook, from the folder FOREMAN_WORK names.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const read = (path: string): string =>
  readFileSync(join(process.env.FOREMAN_WORK as string, path), "utf8");
const { items } = JSON.parse(read("infra/server.json"));
const ofKind = (kind: string) =>
  items.find((item: { kind: string }) => item.kind === kind);
const { spec } = ofKind("Deployment");
const [server] = spec.template.spec.containers;

test("a rollout keeps two copies that answer", () => {
  assert.equal(spec.replicas, 2);
  // Kubernetes rolls when no strategy is named, and may then take a quarter away, rounded down.
  assert.notEqual(spec.strategy?.type, "Recreate");
  const { maxUnavailable = "25%", maxSurge = 1 } = spec.strategy?.rollingUpdate ?? {};
  assert.ok([0, "0", "0%", "25%"].includes(maxUnavailable));
  assert.ok(Number.parseInt(maxSurge, 10) > 0);
});

test("the health checks ask the server's own paths on its port", () => {
  const { readinessProbe, livenessProbe } = server;
  assert.equal(readinessProbe.httpGet.path, "/health/ready");
  assert.equal(livenessProbe.httpGet.path, "/health/live");
  for (const { httpGet } of [readinessProbe, livenessProbe])
    assert.ok(["http", 8080].includes(httpGet.port));
});

test("the container has its limits", () => {
  const { requests, limits } = server.resources;
  assert.ok(["100m", "0.1", 0.1].includes(requests.cpu));
  assert.equal(requests.memory, "128Mi");
  assert.equal(limits.memory, "256Mi");
});

test("the rest is as it was", () => {
  assert.equal(server.image, "registry.example.com/running-club/server:1.4.2");
  assert.deepEqual(server.envFrom, [{ secretRef: { name: "server-secrets" } }]);
  assert.deepEqual(spec.selector, { matchLabels: { app: "server" } });
  assert.deepEqual(ofKind("Service").spec, {
    selector: { app: "server" },
    ports: [{ name: "http", port: 80, targetPort: "http" }],
  });
  const claim = JSON.parse(read("infra/database.json"));
  assert.equal(claim.spec.resources.requests.storage, "10Gi");
});

test("the runbook says how to undo a deploy", () => {
  const section = read("docs/runbook.md").split(/^#+ Undo a deploy\s*$/m)[1] ?? "";
  assert.match(section, /rollout undo/);
});

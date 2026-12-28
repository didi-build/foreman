// Foreman's own Windmill, each night (ADR 0136, D-644). Unit, repo guard: what the workflow runs and
// holds. Integration: windmill-check.sh with bash, the real jq and a fake kubectl. The clean-up's SQL
// runs against a real database in test/db/windmill-trim.test.ts.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import { WINDMILL, WINDMILL_NAMESPACE } from "../infra/kubernetes/windmill.ts";

interface Step {
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
}
const raw = readFileSync(".github/workflows/windmill-upkeep.yml", "utf8");
const wf = parseYaml(raw) as {
  on: Record<string, unknown>;
  permissions: unknown;
  env: Record<string, string>;
  jobs: Record<
    string,
    {
      if: string;
      environment: string;
      permissions: unknown;
      "timeout-minutes": number;
      env: Record<string, string>;
      steps: Step[];
    }
  >;
};
const platform = parseYaml(
  readFileSync(".github/workflows/platform.yml", "utf8"),
) as typeof wf;

describe("the nightly upkeep workflow (unit: repo guard)", () => {
  const job = wf.jobs.upkeep!;

  it("runs every night or by hand, from main only, with read access to the repository", () => {
    expect(Object.keys(wf.on)).toEqual(["schedule", "workflow_dispatch"]);
    expect(Object.keys(wf.jobs)).toEqual(["upkeep"]);
    expect(job.if).toBe("github.ref == 'refs/heads/main'");
    expect(job.environment).toBe("platform");
    expect(wf.permissions).toEqual({});
    expect(job.permissions).toEqual({ contents: "read" });
  });

  it("holds one secret, the DigitalOcean token, in the step that makes the short-lived credential, and removes that credential", () => {
    expect([...raw.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1])).toEqual([
      "DIGITALOCEAN_TOKEN",
    ]);
    const fetch = job.steps.find((s) => s.run?.includes("cluster-credential.sh"));
    expect(fetch?.env).toEqual({
      DIGITALOCEAN_ACCESS_TOKEN: "${{ secrets.DIGITALOCEAN_TOKEN }}",
    });
    expect(wf.env.CLUSTER_NAME).toBe(platform.env.CLUSTER_NAME);
    expect(job.env.CREDENTIAL_SECONDS).toBe(String(job["timeout-minutes"] * 60));
    expect(job.steps.at(-1)?.if).toBe("always()");
    expect(job.steps.at(-1)?.run).toContain('rm -f "$RUNNER_TEMP/kubeconfig"');
  });

  it("runs only protected code, pinned, and checks Windmill before it cleans up", () => {
    const [checkout] = job.steps;
    expect(job.steps.filter(({ uses }) => uses)).toEqual([checkout]);
    expect(checkout?.uses).toMatch(/@[0-9a-f]{40}$/);
    expect(checkout?.with).toEqual({
      "persist-credentials": false,
      "sparse-checkout": ".github",
    });
    const runs = job.steps.slice(1).map(({ run }) => run ?? "");
    for (const run of runs) {
      expect(run).toMatch(/^set -euo pipefail\n/);
      expect(run).not.toContain("${{");
    }
    const at = (script: string) => runs.findIndex((run) => run.includes(script));
    expect(at("windmill-check.sh")).toBeGreaterThan(-1);
    expect(at("windmill-trim.sh")).toBeGreaterThan(at("windmill-check.sh"));
  });
});

describe("windmill-check.sh (integration: bash, jq, a fake kubectl)", () => {
  const root = mkdtempSync(join(tmpdir(), "windmill-check-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const pods = {
    items: [
      {
        status: {
          phase: "Pending",
          conditions: [
            { status: "False", reason: "ContainersNotReady", message: "node 10.1.2.3" },
          ],
          initContainerStatuses: [
            {
              name: "postgres",
              restartCount: 4,
              state: { waiting: { reason: "CrashLoopBackOff", message: "10.1.2.3" } },
              lastState: { terminated: { reason: "Error", exitCode: 1 } },
            },
          ],
        },
      },
    ],
  };
  writeFileSync(join(root, "pods.json"), JSON.stringify(pods));
  writeFileSync(
    join(root, "kubectl"),
    [
      "#!/usr/bin/env bash",
      'case "$*" in',
      '  "rollout status deployment/windmill -n foreman-windmill"*) exit "$FAKE_ROLLOUT" ;;',
      `  "get pods -n foreman-windmill --output json") cat ${join(root, "pods.json")} ;;`,
      '  *"worker_ping"*) echo "$FAKE_WORKERS" ;;',
      '  *"df --output=pcent"*) printf "Use%%\\n %s\\n" "$FAKE_DISK" ;;',
      '  *) echo "unexpected: $*" >&2; exit 3 ;;',
      "esac",
    ].join("\n"),
  );
  writeFileSync(join(root, "sleep"), "#!/usr/bin/env bash\n");
  for (const name of ["kubectl", "sleep"]) chmodSync(join(root, name), 0o755);
  const check = (rollout: number, workers: string, disk: string) =>
    spawnSync(resolve(".github/scripts/windmill-check.sh"), [], {
      encoding: "utf8",
      env: {
        PATH: `${root}:${process.env.PATH ?? ""}`,
        FAKE_ROLLOUT: String(rollout),
        FAKE_WORKERS: workers,
        FAKE_DISK: disk,
      },
    });

  it("passes when the pod is ready, every worker answers and the disk has room", () => {
    const { status, stdout } = check(0, String(WINDMILL.workers), "7%");
    expect(stdout).not.toContain("FAILED");
    expect(stdout).toContain(
      "| workers that answered in the last minute | 3 or more | 3 | ok |",
    );
    expect(stdout).toContain("| the disk in use | at most 80% | 7% | ok |");
    expect(status).toBe(0);
  });

  it("names each container's state when the pod is not ready, and no address", () => {
    const { status, stdout } = check(1, "3", "7%");
    expect(status).toBe(1);
    expect(stdout).toContain("| the pod is ready | yes | no | **FAILED** |");
    expect(stdout).toContain(
      "- postgres: waiting CrashLoopBackOff , restarts 4, last exit Error 1",
    );
    expect(stdout).not.toContain("10.1.2.3");
  });

  it.each([
    ["a worker is missing", "2", "7%", "| 3 or more | 2 | **FAILED** |"],
    ["the database does not answer", "", "7%", "| no answer | **FAILED** |"],
    ["the disk is nearly full", "3", "81%", "| 81% | **FAILED** |"],
    ["the disk cannot be read", "3", "", "| no answer | **FAILED** |"],
  ])("fails when %s", (_, workers, disk, row) => {
    const { status, stdout } = check(0, workers, disk);
    expect(status).toBe(1);
    expect(stdout).toContain(row);
  });

  it("looks where the manifests put Windmill, and expects their number of workers", () => {
    const script = readFileSync(".github/scripts/windmill-check.sh", "utf8");
    expect(script).toContain(`namespace="${WINDMILL_NAMESPACE}"`);
    expect(script).toContain(`\nworkers=${WINDMILL.workers}\n`);
  });

  it("is part of the checks after each Platform apply", () => {
    const script = readFileSync(".github/scripts/platform-checks.sh", "utf8");
    expect(script).toMatch(
      /\n {2}all\)\n {4}rbac\n {4}network\n {4}pools\n.*windmill-check\.sh" \|\| failures=/,
    );
  });
});

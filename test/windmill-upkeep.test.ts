// Foreman's own Windmill, each night (ADR 0136, D-644). Unit, repo guard: what the workflow runs and
// holds. Integration: windmill-check.sh and windmill-setup.sh with
// bash, the real jq and a fake kubectl, the second against a small fake Windmill. The clean-up's SQL
// runs against a real database in test/db/windmill-trim.test.ts.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import {
  WINDMILL,
  WINDMILL_DATABASE,
  WINDMILL_NAMESPACE,
} from "../infra/kubernetes/windmill.ts";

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
    expect(Object.keys(wf.jobs)).toEqual(["upkeep", "setup"]);
    expect(job.if).toBe("github.ref == 'refs/heads/main' && !inputs.set_login");
    expect(job.environment).toBe("platform");
    expect(wf.permissions).toEqual({});
    expect(job.permissions).toEqual({ contents: "read" });
  });

  it("gives the cluster's token and the bucket's key to one step each, and removes the short-lived credential", () => {
    const secretsOf = (part: unknown) =>
      [...JSON.stringify(part).matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]);
    expect(job.steps.map(secretsOf).filter((names) => names.length > 0)).toEqual([
      ["DIGITALOCEAN_TOKEN"],
      [
        "CLOUDFLARE_ACCOUNT_ID",
        "R2_BACKUP_ACCESS_KEY_ID",
        "R2_BACKUP_SECRET_ACCESS_KEY",
      ],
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

  it("runs only protected code, pinned, and cleans up only after the check and the backup", () => {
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
    expect(at("db-backup.sh")).toBeGreaterThan(at("windmill-check.sh"));
    expect(at("db-backup-upload.sh")).toBeGreaterThan(at("db-backup.sh"));
    expect(at("windmill-trim.sh")).toBeGreaterThan(at("db-backup-upload.sh"));
  });

  it("proves the dump on the Postgres that Windmill runs, with no network, and writes no plain dump to the runner", () => {
    const dump = job.steps.find((s) => s.run?.includes("db-backup.sh"));
    expect(dump?.env).toEqual({ POSTGRES_IMAGE: WINDMILL_DATABASE.image });
    expect(dump?.run).toMatch(
      /pg_dump --format=custom --username windmill windmill \|\n\s*docker run --rm --interactive --network none --user postgres /,
    );
    expect(dump?.run?.replaceAll(">/dev/null", "")).not.toContain(">");
    expect(raw).not.toContain("upload-artifact");
  });
});

describe("the login job (unit: repo guard, D-645)", () => {
  const { upkeep, setup } = wf.jobs as Record<
    "upkeep" | "setup",
    (typeof wf.jobs)[string]
  >;

  it("runs only when Didi starts it by hand with set_login, from main", () => {
    expect(setup.if).toBe(
      "github.ref == 'refs/heads/main' && inputs.set_login && github.actor == 'DiademShoukralla'",
    );
    expect(wf.on.workflow_dispatch).toMatchObject({
      inputs: { set_login: { type: "boolean", default: false } },
    });
  });

  it("reaches the cluster as the nightly job does, and gives the password to one step", () => {
    const same = ({ steps, ...rest }: typeof setup) => ({
      ...rest,
      name: undefined,
      if: undefined,
      steps: [...steps.slice(0, 3), steps.at(-1)],
    });
    expect(same(setup)).toEqual(same(upkeep));
    expect(setup.steps).toHaveLength(5);
    expect(setup.steps[3]).toMatchObject({
      env: {
        WINDMILL_ADMIN_PASSWORD: "${{ secrets.WINDMILL_ADMIN_PASSWORD }}",
        WINDMILL_HOST: "windmill.didi.build",
      },
      run: "set -euo pipefail\n.github/scripts/windmill-setup.sh\n",
    });
    expect(raw.match(/secrets\.WINDMILL_ADMIN_PASSWORD/g)).toHaveLength(1);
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

describe("windmill-setup.sh (integration: bash, jq, curl, a fake Windmill on localhost)", () => {
  const PASSWORD = 'made-up"pass\\word-0123456789';
  const root = mkdtempSync(join(tmpdir(), "windmill-setup-"));
  // The port-forward: it only has to stay up, since the fake listens on the forwarded port itself.
  writeFileSync(join(root, "kubectl"), "#!/usr/bin/env bash\nexec sleep 30\n");
  chmodSync(join(root, "kubectl"), 0o755);

  let password = "changeme";
  let stuck = false;
  let settings: Record<string, unknown> = {};
  let workspaces: unknown[] = [];
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk: Buffer) => (text += chunk.toString()));
    request.on("end", () => {
      const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
      const answer = (status: number, value = "") =>
        response.writeHead(status).end(value);
      const path = request.url ?? "";
      if (path === "/api/version") return answer(200, "CE v1.921.2");
      if (path === "/api/auth/login")
        return body.email === "admin@windmill.dev" &&
          (body.password === password || (stuck && body.password === "changeme"))
          ? answer(200, "made-up-session")
          : answer(400, "Bad request: Invalid login");
      if (request.headers.authorization !== "Bearer made-up-session")
        return answer(401);
      if (path === "/api/users/setpassword") password = String(body.password);
      else if (path.startsWith("/api/settings/global/"))
        settings[path.split("/").at(-1) ?? ""] = body.value;
      else if (path === "/api/workspaces/exists")
        return answer(200, String(workspaces.length > 0));
      else if (path === "/api/workspaces/create") workspaces.push(body);
      else if (path !== "/api/auth/logout") return answer(404);
      answer(200, "ok");
    });
  });
  beforeAll(() => new Promise<void>((done) => server.listen(18000, "127.0.0.1", done)));
  afterAll(async () => {
    await new Promise((done) => server.close(done));
    rmSync(root, { recursive: true, force: true });
  });
  beforeEach(() => {
    password = "changeme";
    stuck = false;
    settings = {};
    workspaces = [];
  });
  const setup = (secret: string) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
      const child = spawn(resolve(".github/scripts/windmill-setup.sh"), [], {
        env: {
          PATH: `${root}:${process.env.PATH ?? ""}`,
          WINDMILL_ADMIN_PASSWORD: secret,
          WINDMILL_HOST: "windmill.example",
          WINDMILL_WORKSPACE: "foreman",
        },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      child.on("close", (status) => done({ status, stdout, stderr }));
    });

  it("replaces the first password, sets the address and makes the workspace, and changes nothing the second time", async () => {
    const first = await setup(PASSWORD);
    expect(first.stderr).toBe("");
    expect(first.status).toBe(0);
    expect(first.stdout).toContain("The login has your password now.");
    expect(password).toBe(PASSWORD);
    expect(settings).toEqual({
      base_url: "https://windmill.example",
      disable_stats: true,
    });
    expect(workspaces).toEqual([{ id: "foreman", name: "foreman" }]);

    const second = await setup(PASSWORD);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain("The login already has your password.");
    expect(workspaces).toHaveLength(1);
    // The session shows only as the mask itself.
    for (const { stdout } of [first, second]) {
      expect(stdout).not.toContain(PASSWORD);
      expect(stdout.replaceAll("::add-mask::made-up-session", "")).not.toContain(
        "made-up-session",
      );
    }
  });

  it("stops when the first password still works, or when neither password does", async () => {
    stuck = true;
    const still = await setup(PASSWORD);
    expect(still.status).toBe(1);
    expect(still.stderr).toContain("The password everyone knows still signs in.");
    stuck = false;
    password = "changed-in-windmill-itself";
    const neither = await setup(PASSWORD);
    expect(neither.status).toBe(1);
    expect(neither.stderr).toContain("update the secret");
    expect(password).toBe("changed-in-windmill-itself");
  });

  it("refuses a short password before it calls anything", async () => {
    const { status, stderr } = await setup("too-short");
    expect(status).toBe(1);
    expect(stderr).toContain("20 to 128 characters");
    expect(password).toBe("changeme");
  });
});

// Foreman's own Windmill, each night (ADR 0136, D-644). Unit, repo guard: what the workflow runs and
// holds. Integration: windmill-check.sh, server-memory.sh, windmill-setup.sh, windmill-copy.sh and
// windmill-load.sh with bash, the real jq and a fake kubectl, the last three against a small fake
// Windmill. The clean-up's SQL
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
    expect(Object.keys(wf.jobs)).toEqual(["upkeep", "setup", "copy", "load"]);
    expect(job.if).toBe(
      "github.ref == 'refs/heads/main' && !inputs.set_login && !inputs.copy_from_cloud && !inputs.try_load",
    );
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
    expect(JSON.stringify(upkeep)).not.toContain("WINDMILL_ADMIN_PASSWORD");
  });
});

describe("the copy job (unit: repo guard, D-648)", () => {
  const { setup, copy } = wf.jobs as Record<"setup" | "copy", (typeof wf.jobs)[string]>;

  it("runs only when Didi starts it by hand with copy_from_cloud, from main", () => {
    expect(copy.if).toBe(setup.if.replace("set_login", "copy_from_cloud"));
    expect(wf.on.workflow_dispatch).toMatchObject({
      inputs: { copy_from_cloud: { type: "boolean", default: false } },
    });
  });

  it("reaches the cluster as the login job does, gives both keys to one step, and keeps the log out of the summary", () => {
    expect(copy.steps).toHaveLength(5);
    expect(copy.steps[0]).toEqual({
      ...setup.steps[0],
      with: {
        "persist-credentials": false,
        "sparse-checkout": "/.github/\n/flows/windmill.yaml\n",
        "sparse-checkout-cone-mode": false,
      },
    });
    expect([1, 2, 4].map((i) => copy.steps[i])).toEqual(
      [1, 2, 4].map((i) => setup.steps[i]),
    );
    expect(copy.steps[3]).toMatchObject({
      env: {
        WINDMILL_ADMIN_PASSWORD: "${{ secrets.WINDMILL_ADMIN_PASSWORD }}",
        WINDMILL_CLOUD_READ_TOKEN: "${{ secrets.WINDMILL_CLOUD_READ_TOKEN }}",
      },
      run: "set -euo pipefail\n.github/scripts/windmill-copy.sh\n",
    });
    expect(raw.match(/secrets\.WINDMILL_CLOUD_READ_TOKEN/g)).toHaveLength(1);
  });
});

describe("the busy test (unit: repo guard, D-675)", () => {
  const { setup, load } = wf.jobs as Record<"setup" | "load", (typeof wf.jobs)[string]>;

  it("runs only when Didi starts it by hand with try_load, and reaches the cluster as the login job does", () => {
    expect(load.if).toBe(setup.if.replace("set_login", "try_load"));
    expect(wf.on.workflow_dispatch).toMatchObject({
      inputs: { try_load: { type: "boolean", default: false } },
    });
    expect([0, 1, 2, 5].map((i) => load.steps[i])).toEqual(
      [0, 1, 2, 4].map((i) => setup.steps[i]),
    );
  });

  it("gives the password to the one step that starts the jobs, and keeps its log out of the summary", () => {
    expect(load.steps[3]).toMatchObject({
      env: { CHAT_URL: "https://foreman.didi.build/api/app/session" },
      run: "set -euo pipefail\n.github/scripts/windmill-load.sh\n",
    });
    expect(JSON.stringify(load.steps[4])).not.toContain("secrets.");
  });
});

describe("server-memory.sh (integration: bash, jq, a fake kubectl)", () => {
  const root = mkdtempSync(join(tmpdir(), "server-memory-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const container = (name: string, memory: string, cpu: string, extra = {}) => ({
    name,
    resources: { requests: { memory, cpu } },
    ...extra,
  });
  const files = {
    nodes: { items: [{ metadata: { name: "secret-node-1" } }] },
    node: { status: { allocatable: { memory: "2621440Ki", cpu: "1900m" } } },
    pods: {
      items: [
        {
          // As long as a real cluster's answer: more than one argument can hold.
          metadata: {
            namespace: "kube-system",
            annotations: { a: "a".repeat(2 ** 18) },
          },
          spec: { containers: [container("cilium-agent", "300Mi", "0.3")] },
        },
        {
          metadata: { namespace: "foreman-windmill" },
          spec: {
            initContainers: [
              container("postgres", "128Mi", "50m", { restartPolicy: "Always" }),
              container("once", "999Mi", "1"),
            ],
            containers: [container("server", "128Mi", "50m")],
          },
        },
      ],
    },
    summary: {
      node: { memory: { workingSetBytes: 2 ** 30 }, cpu: { usageNanoCores: 2e8 } },
      pods: [
        {
          podRef: { namespace: "foreman-platform", name: "app-server-abc" },
          containers: [{ name: "app-server", memory: { workingSetBytes: 83886080 } }],
        },
        {
          podRef: { namespace: "kube-system" },
          containers: [{ name: "cilium-agent", memory: { workingSetBytes: 1 } }],
        },
      ],
    },
  };
  for (const [name, value] of Object.entries(files))
    writeFileSync(join(root, name), JSON.stringify(value));
  writeFileSync(
    join(root, "kubectl"),
    [
      "#!/usr/bin/env bash",
      `cd ${root}`,
      'case "$*" in',
      '  "get nodes "*) cat nodes ;;',
      '  "get node "*) cat node ;;',
      '  "get pods "*) cat pods ;;',
      '  "get --raw /api/v1/nodes/secret-node-1/proxy/stats/summary") cat summary ;;',
      "  *) exit 3 ;;",
      "esac",
    ].join("\n"),
  );
  chmodSync(join(root, "kubectl"), 0o755);

  it("shows what is kept for whom and what each of our services uses, and never names the server", () => {
    const { status, stdout, stderr } = spawnSync(
      resolve(".github/scripts/server-memory.sh"),
      [],
      { encoding: "utf8", env: { PATH: `${root}:${process.env.PATH ?? ""}` } },
    );
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(stdout).toContain("| for pods in all | 2560 | 1900 |");
    expect(stdout).toContain("| kept for the system's own pods | 300 | 300 |");
    expect(stdout).toContain("| kept for Foreman and Windmill | 256 | 100 |");
    expect(stdout).toContain("| in use on the whole server now | 1024 | 200 |");
    expect(stdout).toContain("| app-server | 80 |");
    expect(stdout).not.toMatch(/secret-node|cilium/);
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
      "| workers that answered in the last minute | 2 or more | 2 | ok |",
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
    ["a worker is missing", "1", "7%", "| 2 or more | 1 | **FAILED** |"],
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
      /\n {2}all\)\n {4}services\n {4}rbac\n {4}network\n {4}pools\n.*windmill-check\.sh" \|\| failures=/,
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

describe("windmill-copy.sh (integration: bash, jq, curl, a fake Windmill Cloud and our own on localhost)", () => {
  const PASSWORD = "made-up-password-0123456789";
  const PEM = '-----BEGIN MADE UP-----\nab"\\c é\n-----END MADE UP-----\n';
  interface Variable {
    value: string;
    is_secret: boolean;
    description: string;
  }
  const root = mkdtempSync(join(tmpdir(), "windmill-copy-"));
  const flowsFile = join(root, "windmill.yaml");
  writeFileSync(
    flowsFile,
    [
      "# windmill_path: f/foreman/in_a_comment",
      "    - path: platform/key",
      "      windmill_path: f/foreman/platform/some-key",
      "    - name: some_id",
      "      windmill_path: f/foreman/some_id",
      "    - name: written_by_the_deploy",
    ].join("\n"),
  );
  // Windmill Cloud answers on https only, so this curl sends its made-up host to the fake.
  const script = (name: string, ...lines: string[]) => {
    writeFileSync(join(root, name), ["#!/usr/bin/env bash", ...lines, ""].join("\n"));
    chmodSync(join(root, name), 0o755);
  };
  script("kubectl", "exec sleep 30");
  const realCurl = spawnSync("which", ["curl"], { encoding: "utf8" }).stdout.trim();
  script(
    "curl",
    'config="$(cat)"',
    `exec ${realCurl} "$@" <<<"\${config//https:\\/\\/cloud.example\\/api/http://127.0.0.1:18000/cloud}"`,
  );

  let cloud: Record<string, Variable> = {};
  let own: Record<string, Variable> = {};
  let folder = false;
  let writes: string[] = [];
  let garble = false;
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk: Buffer) => (text += chunk.toString()));
    request.on("end", () => {
      const answer = (status: number, value = "") =>
        response.writeHead(status).end(value);
      const [, side, route = ""] =
        /^\/(cloud|api)(\/[^?]*)/.exec(request.url ?? "") ?? [];
      const bearer = request.headers.authorization;
      const path = route.replace(/^\/w\/foreman\/variables\/(get|update)\//, "");
      if (route === "/version") return answer(200, "CE v1.921.2");
      if (route === "/auth/login")
        return (JSON.parse(text) as { password: string }).password === PASSWORD
          ? answer(200, "made-up-session")
          : answer(400);
      if (side === "cloud") {
        if (bearer !== "Bearer made-up-read-token") return answer(401, PEM);
        if (request.method !== "GET") return answer(403);
      } else if (bearer !== "Bearer made-up-session") return answer(401);
      const held = side === "cloud" ? cloud : own;
      if (route.includes("/variables/get/"))
        return held[path] && request.url?.endsWith("?decrypt_secret=true")
          ? answer(200, JSON.stringify({ path, edited_by: side, ...held[path] }))
          : answer(404);
      if (route === "/w/foreman/folders/exists/foreman")
        return answer(200, String(folder));
      if (route === "/w/foreman/folders/create") folder = true;
      else if (route.includes("/variables/")) {
        const { path: created, ...variable } = JSON.parse(text) as Variable & {
          path?: string;
        };
        if (garble) variable.value = variable.value.trim();
        own[created ?? path] = variable;
        writes.push(created ?? path);
      } else if (route !== "/auth/logout") return answer(404);
      answer(200, "ok");
    });
  });
  beforeAll(() => new Promise<void>((done) => server.listen(18000, "127.0.0.1", done)));
  afterAll(async () => {
    await new Promise((done) => server.close(done));
    rmSync(root, { recursive: true, force: true });
  });
  beforeEach(() => {
    cloud = {
      "f/foreman/platform/some-key": { value: PEM, is_secret: true, description: "a" },
      "f/foreman/some_id": { value: "made-up-id", is_secret: false, description: "" },
    };
    own = {};
    folder = false;
    writes = [];
    garble = false;
  });
  const copy = (token = "made-up-read-token") =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
      const child = spawn(resolve(".github/scripts/windmill-copy.sh"), [], {
        env: {
          PATH: `${root}:${process.env.PATH ?? ""}`,
          FLOWS_FILE: flowsFile,
          WINDMILL_ADMIN_PASSWORD: PASSWORD,
          WINDMILL_CLOUD_READ_TOKEN: token,
          WINDMILL_CLOUD_HOST: "cloud.example",
          WINDMILL_WORKSPACE: "foreman",
        },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      child.on("close", (status) => done({ status, stdout, stderr }));
    });

  it("copies each value exactly, secrets as secrets, then changes only what differs, and shows no value", async () => {
    const first = await copy();
    expect(first.stderr).toBe("");
    expect(first.status).toBe(0);
    expect(own).toEqual(cloud);
    expect(folder).toBe(true);
    expect(first.stdout).toContain("2 of 2 values are the same in both.");

    writes = [];
    cloud["f/foreman/some_id"]!.value = "another-made-up-id";
    const second = await copy();
    expect(second.status).toBe(0);
    expect(writes).toEqual(["f/foreman/some_id"]);
    expect(own).toEqual(cloud);
    expect(second.stdout).toContain("`f/foreman/platform/some-key`: the same already");
    for (const { stdout } of [first, second])
      expect(stdout).not.toMatch(/MADE UP|made-up-id|made-up-read-token/);
  });

  it("names a value that Windmill Cloud does not hold, and copies the rest", async () => {
    delete cloud["f/foreman/platform/some-key"];
    const { status, stdout } = await copy();
    expect(status).toBe(0);
    expect(stdout).toContain(
      "`f/foreman/platform/some-key`: **not on Windmill Cloud**",
    );
    expect(stdout).toContain("1 of 2 values are the same in both.");
    expect(own).toEqual(cloud);
  });

  it("stops when Windmill Cloud refuses the key, or when a value reads back changed", async () => {
    const refused = await copy("wrong");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("(HTTP status 401)");
    expect(refused.stderr).not.toContain("MADE UP");
    expect(own).toEqual({});
    garble = true;
    const changed = await copy();
    expect(changed.status).toBe(1);
    expect(changed.stderr).toContain("does not read back as it was written");
  });
});

describe("windmill-load.sh (integration: bash, jq, curl, a fake Windmill and app on localhost)", () => {
  const root = mkdtempSync(join(tmpdir(), "windmill-load-"));
  const jobs = 6;
  let started = 0;
  let asked = 0;
  let slow = false;
  let failing = false;
  const script = (name: string, ...lines: string[]) => {
    writeFileSync(join(root, name), ["#!/usr/bin/env bash", ...lines, ""].join("\n"));
    chmodSync(join(root, name), 0o755);
  };
  // The port-forward only has to stay up; `sleep` is faked, so it cannot use it.
  script(
    "kubectl",
    'if [ "$1" = port-forward ]; then exec tail -f /dev/null; fi',
    `echo '{"items":[{"metadata":{"namespace":"foreman-platform"},"status":{"containerStatuses":[{"restartCount":2}]}}]}'`,
  );
  script("sleep", "exit 0");
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      const path = request.url ?? "";
      const answer = (status: number, value = "") =>
        response.writeHead(status).end(value);
      if (path === "/chat")
        return void setTimeout(() => answer(401), slow && started > 0 ? 450 : 0);
      if (path === "/api/version" || path === "/api/auth/logout") return answer(200);
      if (path === "/api/auth/login") return answer(200, "made-up-session");
      if (path === "/api/w/foreman/jobs/run/preview")
        return answer(201, `job-${++started}`);
      if (path.startsWith("/api/w/foreman/jobs_u/get/job-")) {
        // The first round finds two running, as Windmill's two workers do; then all have ended.
        const first = ++asked <= jobs;
        return answer(
          200,
          JSON.stringify(
            first
              ? { type: "QueuedJob", running: asked <= 2 }
              : { type: "CompletedJob", success: !failing, mem_peak: 332800 },
          ),
        );
      }
      return answer(404);
    });
  });
  beforeAll(() => new Promise<void>((done) => server.listen(18000, "127.0.0.1", done)));
  afterAll(async () => {
    await new Promise((done) => server.close(done));
    rmSync(root, { recursive: true, force: true });
  });
  beforeEach(() => {
    started = asked = 0;
    slow = failing = false;
  });
  const load = () =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
      const child = spawn(resolve(".github/scripts/windmill-load.sh"), [], {
        env: {
          PATH: `${root}:${process.env.PATH ?? ""}`,
          WINDMILL_ADMIN_PASSWORD: "made-up-password-0123456789",
          WINDMILL_WORKSPACE: "foreman",
          CHAT_URL: "http://127.0.0.1:18000/chat",
        },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      child.on("close", (status) => done({ status, stdout, stderr }));
    });

  it("passes when the app answers as fast as before, and counts the jobs that ran at once", async () => {
    const { status, stdout, stderr } = await load();
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(stdout).toContain("| requests | 40 | 20 |");
    expect(stdout).toContain(
      "6 of 6 made-up jobs succeeded, at most 2 at once, each with up to 325 MiB. New restarts: 0.",
    );
  });

  it("fails when the app gets slower, or when a job fails", async () => {
    slow = true;
    const slower = await load();
    expect(slower.status).toBe(1);
    expect(slower.stderr).toContain("The chat got slower");
    slow = false;
    started = asked = 0;
    failing = true;
    const failed = await load();
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("Not every made-up job succeeded.");
  }, 40_000);
});

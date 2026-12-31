import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { AGENTS_POOL } from "../src/adapters/agent-runtime/kubernetes/manifests.ts";
import { APP_ROUTES } from "../src/app-server/handler.ts";
import {
  APP_SERVER,
  DEFAULT_DATABASE_PORT,
  PLATFORM_POOL,
  RECEIVER,
  STATE_API_PUBLIC,
  TUNNEL_EDGE_PORT,
  serviceUrl,
} from "../infra/kubernetes/platform.ts";
import {
  WINDMILL,
  WINDMILL_NAMESPACE,
  WINDMILL_POOL,
} from "../infra/kubernetes/windmill.ts";
import { PROJECT_SLUG, projectStagingUrl } from "../src/core/project-repository.ts";
import { isProjectEntrySlug, parseProjectEntry } from "../src/core/project-entry.ts";

// Unit: static checks on the cluster's infrastructure code (ADR 0106, ADR 0110, D-188, D-193 to
// D-195). OpenTofu is not run here; these read the .tf files as text, so they hold without
// credentials, a backend or a provider download.

const DO_MODULE = "infra/modules/platform/digitalocean";
const CF_MODULE = "infra/modules/platform/cloudflare";
const STACK = "infra/stacks/factory";

function listTf(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === ".terraform" ? [] : listTf(path);
    return entry.name.endsWith(".tf") ? [path] : [];
  });
}

/** HCL with whole-line and trailing comments removed. URLs inside strings are kept. */
const code = (text: string): string =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*(#|\/\/).*$/gm, "")
    .replace(/\s+#\s.*$/gm, "");

const read = (dir: string): string =>
  listTf(dir)
    .map((path) => code(readFileSync(path, "utf8")))
    .join("\n");

/** The bodies of every block whose header matches, braces balanced. */
function blocks(text: string, header: RegExp): string[] {
  const found: string[] = [];
  const pattern = new RegExp(`${header.source}\\s*\\{`, "g");
  for (const match of text.matchAll(pattern)) {
    let depth = 1;
    let i = (match.index ?? 0) + match[0].length;
    const start = i;
    while (depth > 0 && i < text.length) {
      if (text[i] === "{") depth++;
      if (text[i] === "}") depth--;
      i++;
    }
    found.push(text.slice(start, i - 1));
  }
  return found;
}

function only(text: string, header: RegExp): string {
  const found = blocks(text, header);
  expect(found, `exactly one block matching ${header}`).toHaveLength(1);
  return found[0] ?? "";
}

/** `key = "value"` pairs at any depth of a block body. */
const attrs = (body: string): Record<string, string> =>
  Object.fromEntries(
    [...body.matchAll(/"?([\w/.-]+)"?\s*=\s*"([^"]*)"/g)].map((m) => [m[1], m[2]]),
  );

const doCode = read(DO_MODULE);
const cfCode = read(CF_MODULE);
const stackCode = read(STACK);
const allInfra = read("infra");

describe("DigitalOcean cluster module (unit: ADR 0106 section 1, D-193, D-194)", () => {
  const cluster = only(doCode, /resource\s+"digitalocean_kubernetes_cluster"\s+"this"/);

  it("declares the provider with an exact version", () => {
    const versions = only(doCode, /digitalocean\s*=/);
    expect(versions).toMatch(/source\s*=\s*"digitalocean\/digitalocean"/);
    expect(versions).toMatch(/version\s*=\s*"\d+\.\d+\.\d+"/);
  });

  it("is one cluster in tor1 with the standard control plane", () => {
    expect(
      blocks(doCode, /resource\s+"digitalocean_kubernetes_cluster"\s+"\w+"/),
    ).toHaveLength(1);
    expect(only(doCode, /variable\s+"region"/)).toMatch(/default\s*=\s*"tor1"/);
    expect(stackCode).toMatch(/region\s*=\s*"tor1"/);
    expect(cluster).toMatch(/\bha\s*=\s*false/);
    expect(cluster).toMatch(/auto_upgrade\s*=\s*var\.auto_upgrade/);
    expect(only(cluster, /maintenance_policy/)).toMatch(
      /day\s*=\s*var\.maintenance_day/,
    );
  });

  it("has a platform and a Windmill pool of one 2 vCPU / 4 GB node, and an agents pool of at most one", () => {
    expect(only(doCode, /variable\s+"node_size"/)).toMatch(
      /default\s*=\s*"s-2vcpu-4gb"/,
    );
    const platform = only(cluster, /node_pool/);
    expect(platform).toMatch(/name\s*=\s*"platform"/);
    const agents = only(
      doCode,
      /resource\s+"digitalocean_kubernetes_node_pool"\s+"agents"/,
    );
    const windmill = only(
      doCode,
      /resource\s+"digitalocean_kubernetes_node_pool"\s+"windmill"/,
    );
    expect(agents).toMatch(/name\s*=\s*"agents"/);
    expect(
      blocks(doCode, /resource\s+"digitalocean_kubernetes_node_pool"\s+"\w+"/),
    ).toHaveLength(2);
    expect(windmill).toMatch(/name\s*=\s*"windmill"/);
    expect(windmill).toMatch(/size\s*=\s*var\.node_size/);
    expect(stackCode).toMatch(/windmill_node_count\s*=\s*1\b/);
    expect(stackCode).toMatch(/platform_node_count\s*=\s*1\b/);
    expect(stackCode).toMatch(/agents_max_nodes\s*=\s*1\b/);
  });

  it("has an agents' server only while there is work, and keeps it past the next reconcile pass (D-673)", () => {
    const agents = only(
      doCode,
      /resource\s+"digitalocean_kubernetes_node_pool"\s+"agents"/,
    );
    expect(agents).toMatch(/auto_scale\s*=\s*true/);
    expect(agents).toMatch(/min_nodes\s*=\s*0\b/);
    expect(agents).toMatch(/max_nodes\s*=\s*var\.agents_max_nodes/);
    expect(agents).not.toMatch(/node_count/);
    // The chat's server and Windmill's never scale.
    expect(only(cluster, /node_pool/)).toMatch(/auto_scale\s*=\s*false/);

    expect(only(cluster, /cluster_autoscaler_configuration/)).toMatch(
      /scale_down_unneeded_time\s*=\s*var\.agents_idle_time/,
    );
    expect(only(cluster, /cluster_autoscaler_configuration/)).toMatch(
      /scale_down_utilization_threshold\s*=\s*0\.5\b/,
    );
    const idle = only(doCode, /variable\s+"agents_idle_time"/);
    const minutes = Number(/default\s*=\s*"(\d+)m"/.exec(idle)?.[1]);
    const { flows } = parse(readFileSync("flows/windmill.yaml", "utf8")) as {
      flows: { name: string; schedule?: { every_minutes: number } }[];
    };
    for (const name of ["reconcile", "weekly_model_test"]) {
      const every = flows.find((f) => f.name === name)?.schedule?.every_minutes;
      expect(minutes, name).toBeGreaterThan(every ?? Infinity);
    }
  });

  it("labels and taints the agents pool exactly as the runtime adapter's pods expect", () => {
    const agents = only(
      doCode,
      /resource\s+"digitalocean_kubernetes_node_pool"\s+"agents"/,
    );
    expect(attrs(only(agents, /labels\s*=/))).toEqual({
      [AGENTS_POOL.key]: AGENTS_POOL.value,
    });
    expect(attrs(only(agents, /taint/))).toEqual({
      key: AGENTS_POOL.key,
      value: AGENTS_POOL.value,
      effect: "NoSchedule",
    });
  });

  it("keeps every other pod off the Windmill pool, which goes away once Windmill has moved to the platform's (D-675)", () => {
    const windmill = only(
      doCode,
      /resource\s+"digitalocean_kubernetes_node_pool"\s+"windmill"/,
    );
    expect(attrs(only(windmill, /labels\s*=/))).toEqual({
      [WINDMILL_POOL.key]: "windmill",
    });
    expect(attrs(only(windmill, /taint/))).toEqual({
      key: WINDMILL_POOL.key,
      value: "windmill",
      effect: "NoSchedule",
    });
  });

  it("labels the platform pool as the platform manifests select, with no taint", () => {
    const platform = only(cluster, /node_pool/);
    expect(attrs(only(platform, /labels\s*=/))).toEqual({
      [PLATFORM_POOL.key]: PLATFORM_POOL.value,
    });
    expect(blocks(platform, /taint/)).toEqual([]);
  });

  it("limits the API endpoint to listed addresses when given (D-189)", () => {
    const firewall = only(cluster, /control_plane_firewall/);
    expect(firewall).toMatch(/allowed_addresses\s*=\s*var\.api_allowed_addresses/);
    expect(firewall).toMatch(
      /enabled\s*=\s*length\(var\.api_allowed_addresses\)\s*>\s*0/,
    );
  });

  it("keeps the provider's stored admin credential short-lived", () => {
    expect(cluster).toMatch(
      /kubeconfig_expire_seconds\s*=\s*var\.kubeconfig_expire_seconds/,
    );
    const lifetime = only(doCode, /variable\s+"kubeconfig_expire_seconds"/);
    expect(Number(/default\s*=\s*(\d+)/.exec(lifetime)?.[1])).toBeLessThanOrEqual(3600);
  });
});

describe("cloud firewall (unit: ADR 0106 section 1, D-195)", () => {
  const firewall = only(doCode, /resource\s+"digitalocean_firewall"\s+"workers"/);

  it("covers the cluster's worker nodes", () => {
    expect(firewall).toMatch(
      /tags\s*=\s*\["k8s:\$\{digitalocean_kubernetes_cluster\.this\.id\}"\]/,
    );
  });

  it("has no inbound rule anywhere in infra/, so nothing public is open", () => {
    expect(allInfra).not.toMatch(/inbound_rule/);
    expect(allInfra).not.toMatch(/source_addresses/);
  });

  it("allows outbound HTTPS, DNS, the database pooler and the tunnel edge only, plus ports Didi approves", () => {
    const fixed = blocks(firewall, /\boutbound_rule/).map((rule) => {
      const a = attrs(rule);
      return `${a.protocol}/${a.port_range}`;
    });
    expect(fixed.sort()).toEqual([
      "tcp/443",
      "tcp/53",
      `tcp/${DEFAULT_DATABASE_PORT}`,
      `tcp/${TUNNEL_EDGE_PORT}`,
      "udp/53",
      `udp/${TUNNEL_EDGE_PORT}`,
    ]);
    const dynamic = only(firewall, /dynamic\s+"outbound_rule"/);
    expect(dynamic).toMatch(/for_each\s*=\s*toset\(var\.extra_outbound_tcp_ports\)/);
    expect(only(doCode, /variable\s+"extra_outbound_tcp_ports"/)).toMatch(
      /default\s*=\s*\[\]/,
    );
    expect(only(stackCode, /variable\s+"extra_outbound_tcp_ports"/)).toMatch(
      /default\s*=\s*\[\]/,
    );
  });
});

describe("outputs (unit: D-188, D-195)", () => {
  const outputs = listTf("infra").flatMap((path) => {
    const text = code(readFileSync(path, "utf8"));
    return [...text.matchAll(/output\s+"([\w-]+)"\s*\{/g)].map((m) => {
      const name = m[1] ?? "";
      return { name, body: only(text, new RegExp(`output\\s+"${name}"`)) };
    });
  });
  const CREDENTIAL =
    /kube_?config|raw_config|client_key|client_certificate|token|password|secret/i;

  it("found the outputs to check", () => {
    expect(outputs.map((o) => o.name)).toEqual(
      expect.arrayContaining(["cluster_id", "endpoint", "cluster_ca_certificate"]),
    );
  });

  it("never exposes a kubeconfig, key or token, except the sensitive tunnel token", () => {
    for (const { name, body } of outputs) {
      const value = /value\s*=\s*(.*)/.exec(body)?.[1] ?? "";
      const withoutCa = value.replace(/kube_config\[0\]\.cluster_ca_certificate/, "");
      if (name === "receiver_tunnel_token") {
        expect(body, name).toMatch(/sensitive\s*=\s*true/);
        continue;
      }
      expect(name, name).not.toMatch(CREDENTIAL);
      expect(withoutCa, name).not.toMatch(CREDENTIAL);
    }
  });

  it("marks the factory stack's API address sensitive, so its public plan and apply never show it (D-349)", () => {
    const endpoint = only(stackCode, /output\s+"cluster_endpoint"/);
    expect(endpoint).toMatch(/value\s*=\s*module\.cluster\.endpoint\b/);
    expect(endpoint).toMatch(/sensitive\s*=\s*true/);
  });

  it("gives the cluster CA as the only part of the admin credential", () => {
    const ca = outputs.find(
      (o) => o.name === "cluster_ca_certificate" && /kube_config/.test(o.body),
    );
    expect(ca?.body).toMatch(/kube_config\[0\]\.cluster_ca_certificate/);
  });
});

describe("receiver tunnel (unit: D-195)", () => {
  it("routes one host name and the webhook path to the receiver's internal Service, and the planning path only when set", () => {
    const config = only(
      cfCode,
      /resource\s+"cloudflare_zero_trust_tunnel_cloudflared_config"\s+"receiver"/,
    );
    const rules = [...config.matchAll(/service\s*=\s*([^\n]+)/g)].map((m) =>
      m[1]?.trim(),
    );
    expect(rules).toEqual([
      "var.receiver_tunnel.service_url",
      "var.planning_service_url",
      "var.app.service_url",
      "var.windmill.service_url",
      '"http_status:404"',
    ]);
    expect(only(stackCode, /variable\s+"receiver_service_url"/)).toContain(
      `default     = "${serviceUrl(RECEIVER)}"`,
    );
    expect(only(stackCode, /variable\s+"receiver_webhook_path"/)).toContain(
      `default     = "^${RECEIVER.webhookPath}$"`,
    );
  });

  it("forwards only the webhook path under /api to the receiver, not the old path or a near miss (D-343)", () => {
    const declared = /default\s*=\s*"([^"]+)"/.exec(
      only(stackCode, /variable\s+"receiver_webhook_path"/),
    )?.[1];
    expect(declared).toBe("^/api/github/webhook$");
    const webhookPath = new RegExp(declared ?? "");
    expect(webhookPath.test("/api/github/webhook")).toBe(true);
    for (const path of [
      "/github/webhook",
      "/api/github/webhook/",
      "/api/github/webhook/extra",
      "/api/github",
      "/API/github/webhook",
      "/api/GitHub/webhook",
      "/api/api/github/webhook",
      "/x/api/github/webhook",
      "/api/plans",
      "/",
    ]) {
      expect(webhookPath.test(path), path).toBe(false);
    }
  });

  it("validates that the tunnel targets an in-cluster Service", () => {
    expect(only(cfCode, /variable\s+"receiver_tunnel"/)).toMatch(
      /svc\\\\.cluster\\\\.local/,
    );
    expect(only(cfCode, /variable\s+"planning_service_url"/)).toMatch(
      /svc\\\\.cluster\\\\.local/,
    );
  });

  it("forwards exactly the planning chat's paths to the state API's public Service, on the receiver's host name, only after Didi's tunnel gate (D-271, D-282)", () => {
    const config = only(
      cfCode,
      /resource\s+"cloudflare_zero_trust_tunnel_cloudflared_config"\s+"receiver"/,
    );
    // The path is fixed in the module, not a setting, so no variable can widen it.
    const paths = [...config.matchAll(/path\s*=\s*([^\n]+)/g)].map((m) => m[1]?.trim());
    expect(paths).toEqual([
      "var.receiver_tunnel.path",
      `"${STATE_API_PUBLIC.tunnelPath}"`,
      `"${APP_SERVER.tunnelPath}"`,
      // Windmill's own host name, every path, then the 404.
      "null",
      "null",
    ]);
    expect(config).toMatch(/var\.planning_service_url == null \? \[\] :/);
    expect(only(cfCode, /variable\s+"planning_service_url"/)).toMatch(
      /default\s*=\s*null/,
    );
    expect(stackCode).toMatch(
      /planning_service_url\s*=\s*var\.expose_planning_route \? var\.planning_service_url : null/,
    );
    expect(only(stackCode, /variable\s+"expose_planning_route"/)).toMatch(
      /default\s*=\s*false/,
    );
    expect(only(stackCode, /variable\s+"planning_service_url"/)).toContain(
      `default     = "${serviceUrl(STATE_API_PUBLIC)}"`,
    );
    // No new DNS record: the path rides on the receiver's host name. The module's other records
    // are the scratch stack's TXT records and each project's staging name (D-357).
    expect(
      [...cfCode.matchAll(/resource\s+"cloudflare_dns_record"\s+"(\w+)"/g)]
        .map((m) => m[1])
        .sort(),
    ).toEqual(["project", "receiver", "txt", "windmill"]);
  });

  it("matches the planning chat's four paths under /api and nothing else (D-282, D-343)", () => {
    expect(STATE_API_PUBLIC.tunnelPath).toBe(
      "^/api/(plans|planning/projects/[a-z0-9][a-z0-9-]{0,99}/(submissions|feedback|accepted))$",
    );
    const tunnelPath = new RegExp(STATE_API_PUBLIC.tunnelPath);
    for (const path of [
      "/api/plans",
      "/api/planning/projects/rehearsal/submissions",
      "/api/planning/projects/rehearsal/feedback",
      "/api/planning/projects/a-1/accepted",
      `/api/planning/projects/${"a".repeat(100)}/submissions`,
    ]) {
      expect(tunnelPath.test(path), path).toBe(true);
    }
    for (const path of [
      // The old paths, without the prefix.
      "/plans",
      "/planning/projects/rehearsal/submissions",
      "/planning/projects/rehearsal/feedback",
      "/planning/projects/a-1/accepted",
      // Near misses.
      "/",
      "/api",
      "/api/",
      "/health",
      "/api/health",
      "/api/ideas",
      "/api/decisions",
      "/api/attention",
      "/api/github/webhook",
      "/api/plans/",
      "/api/plans/extra",
      "/api/xplans",
      "/api//plans",
      "/api/api/plans",
      "/API/plans",
      "/apiplans",
      "/x/api/plans",
      "/api/planning/projects/rehearsal",
      "/api/planning/projects/rehearsal/",
      "/api/planning/projects/rehearsal/runs",
      "/api/planning/projects/rehearsal/submissions/",
      "/api/planning/projects/rehearsal/submissions/extra",
      "/api/planning/projects/Rehearsal/submissions",
      "/api/planning/projects/rehearsal/Submissions",
      "/api/planning/projects/-x/submissions",
      "/api/planning/projects/a/b/submissions",
      "/api/planning/projects/../submissions",
      `/api/planning/projects/${"a".repeat(101)}/submissions`,
    ]) {
      expect(tunnelPath.test(path), path).toBe(false);
    }
  });

  it("publishes the host name as a proxied CNAME to the tunnel", () => {
    const record = only(cfCode, /resource\s+"cloudflare_dns_record"\s+"receiver"/);
    expect(record).toMatch(/type\s*=\s*"CNAME"/);
    expect(record).toMatch(/proxied\s*=\s*true/);
    expect(record).toMatch(/cfargotunnel\.com/);
  });

  it("creates the DNS record only once Didi approves it (a separate DNS gate)", () => {
    const record = only(cfCode, /resource\s+"cloudflare_dns_record"\s+"receiver"/);
    expect(record).toMatch(/count\s*=.*var\.receiver_tunnel\.publish_dns \? 1 : 0/);
    expect(only(stackCode, /variable\s+"publish_receiver_dns"/)).toMatch(
      /default\s*=\s*false/,
    );
  });
});

describe("Foreman's own Windmill at its own host name (unit: ADR 0136, D-645)", () => {
  it("goes online only with publish_windmill: one route to its Service and one proxied record", () => {
    expect(only(stackCode, /variable\s+"publish_windmill"/)).toMatch(
      /default\s*=\s*false/,
    );
    expect(stackCode).toMatch(
      /windmill\s*=\s*var\.publish_windmill \? \{\s*hostname\s*=\s*"windmill\.\$\{local\.project_domain\}"\s*service_url\s*=\s*var\.windmill_service_url\s*\} : null/,
    );
    expect(only(stackCode, /variable\s+"windmill_service_url"/)).toContain(
      `default     = "http://${WINDMILL.name}.${WINDMILL_NAMESPACE}.svc.cluster.local:${WINDMILL.port}"`,
    );
    const record = only(cfCode, /resource\s+"cloudflare_dns_record"\s+"windmill"/);
    expect(record).toMatch(/count\s*=\s*var\.windmill == null \? 0 : 1/);
    expect(record).toMatch(/type\s*=\s*"CNAME"/);
    expect(record).toMatch(/proxied\s*=\s*true/);
    expect(record).toMatch(/cfargotunnel\.com/);
    const config = only(
      cfCode,
      /resource\s+"cloudflare_zero_trust_tunnel_cloudflared_config"\s+"receiver"/,
    );
    expect(config).toMatch(
      /var\.windmill == null \? \[\] : \[\s*\{\s*hostname = var\.windmill\.hostname\s*path\s*= null\s*service\s*= var\.windmill\.service_url/,
    );
    expect(only(cfCode, /variable\s+"windmill"/)).toMatch(/svc\\\\.cluster\\\\.local/);
  });
});

describe("the app on the receiver's host name (unit: ADR 0126, D-584, N-96)", () => {
  const route = (name: string) =>
    only(cfCode, new RegExp(`resource\\s+"cloudflare_workers_route"\\s+"${name}"`));

  it("sends everything to the app's Worker except /api, which names no Worker and is made first", () => {
    expect(route("app")).toMatch(
      /pattern\s*=\s*"\$\{var\.receiver_tunnel\.hostname\}\/\*"/,
    );
    expect(route("app")).toMatch(/script\s*=\s*var\.app\.worker/);
    expect(route("app")).toMatch(
      /depends_on\s*=\s*\[cloudflare_workers_route\.app_api\]/,
    );
    expect(route("app_api")).toMatch(
      /pattern\s*=\s*"\$\{var\.receiver_tunnel\.hostname\}\/api\/\*"/,
    );
    expect(route("app_api")).not.toMatch(/\bscript\b/);
  });

  it("uses the app's Service and the Worker that the staging deploy uploads", () => {
    expect(only(stackCode, /variable\s+"app_service_url"/)).toContain(
      `default     = "${serviceUrl(APP_SERVER)}"`,
    );
    expect(only(stackCode, /variable\s+"app_worker"/)).toContain(
      'default     = "foreman-app-staging"',
    );
    expect(only(cfCode, /variable\s+"app"/)).toMatch(/svc\\\\.cluster\\\\.local/);
  });

  it("lets the tunnel pass exactly the service's own routes", () => {
    const path = new RegExp(APP_SERVER.tunnelPath);
    for (const [, served = ""] of APP_ROUTES.map((name) => name.split(" ")))
      expect(path.test(served), served).toBe(true);
    for (const refused of [
      "/health",
      "/api/app",
      "/api/app/",
      "/api/app/workspace/",
      "/api/app/workspace/extra",
      "/api/app/sign-in",
      "/api/app/sign-in/google/session",
      "/api/app/health",
      "/x/api/app/workspace",
      "/api/plans",
    ])
      expect(path.test(refused), refused).toBe(false);
  });
});

describe("factory stack (unit: ADR 0110)", () => {
  it("keeps its own state key and enforces state and plan encryption", () => {
    expect(stackCode).toMatch(/key\s*=\s*"factory\/[a-z]+\.tfstate"/);
    expect(only(stackCode, /\bstate/)).toMatch(/enforced\s*=\s*true/);
    expect(only(stackCode, /\bplan/)).toMatch(/enforced\s*=\s*true/);
    expect(only(stackCode, /variable\s+"state_encryption_passphrase"/)).toMatch(
      /ephemeral\s*=\s*true/,
    );
  });

  it("wires the platform modules with variables, naming no provider", () => {
    expect(stackCode).not.toMatch(/required_providers|^\s*provider\s+"/m);
    expect(stackCode).toMatch(
      /source\s*=\s*"\.\.\/\.\.\/modules\/platform\/digitalocean"/,
    );
    expect(stackCode).toMatch(
      /source\s*=\s*"\.\.\/\.\.\/modules\/platform\/cloudflare"/,
    );
  });
});

/** An HCL quoted template such as `"${each.key}/*"`, filled in from the values given by name. */
function fill(template: string, values: Record<string, string>): string {
  const body = /^"([^"]*)"$/.exec(template.trim())?.[1];
  if (body === undefined) throw new Error(`not a quoted template: ${template}`);
  return body.replace(/\$\{([\w.]+)\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`no value for ${name} in ${template}`);
    return value;
  });
}

/** The value of an HCL quoted string as OpenTofu reads it: `\\` is one backslash. */
const hclString = (literal: string): string => literal.replace(/\\\\/g, "\\");

describe("each project's staging name and Workers route (unit: D-345, D-357, O-112)", () => {
  // The receiver's host name, RECEIVER_HOSTNAME in the infra environments (D-343, runbook step 3).
  const RECEIVER_HOST = "foreman.didi.build";
  const stackLocals = only(stackCode, /\blocals/);
  const edge = only(stackCode, /module\s+"edge"/);
  const variable = only(cfCode, /variable\s+"project_staging"/);
  const moduleLocals = only(cfCode, /\blocals/);
  const record = only(cfCode, /resource\s+"cloudflare_dns_record"\s+"project"/);
  const route = only(cfCode, /resource\s+"cloudflare_workers_route"\s+"project"/);

  const domain = /project_domain\s*=\s*"([^"]+)"/.exec(stackLocals)?.[1] ?? "";

  // The module's map of host names: `for <slug> in <slugs> : <key> => <slug> if <key> != <receiver>`.
  const hosts =
    /project_hosts\s*=\s*\{\s*for\s+(\w+)\s+in\s+try\(var\.project_staging\.slugs, \[\]\)\s*:\s*("[^"]*")\s*=>\s*(\w+)\s+if\s+("[^"]*")\s*!=\s*local\.receiver_hostname\s*\}/.exec(
      moduleLocals,
    );
  const [, each = "", keyTemplate = "", value = "", kept = ""] = hosts ?? [];

  /** What the module makes for these slugs, read from its own expressions. */
  function planned(slugs: string[], receiver: string | null) {
    const projectHosts = slugs
      .map((slug) => ({
        slug,
        host: fill(keyTemplate, { [each]: slug, "var.project_staging.domain": domain }),
        kept: fill(kept, { [each]: slug, "var.project_staging.domain": domain }),
      }))
      .filter((p) => p.kept !== receiver);
    const pattern = /pattern\s*=\s*("[^"]*")/.exec(route)?.[1] ?? "";
    const script = /script\s*=\s*("[^"]*")/.exec(route)?.[1] ?? "";
    return {
      records: projectHosts.map((p) => p.host),
      routes: projectHosts.map((p) => ({
        pattern: fill(pattern, { "each.key": p.host }),
        script: fill(script, { "each.value": p.slug }),
      })),
    };
  }

  // The stack's reading of the settings repository (D-377, ADR 0118 appendix A, O-157).
  const checkoutPath =
    /projects_checkout\s*=\s*"\$\{path\.module\}\/([^"]+)"/.exec(stackLocals)?.[1] ??
    "";
  const targetMap =
    /deploy_target_has_name\s*=\s*\{\s*cloudflare\s*=\s*(true|false),\s*cluster\s*=\s*(true|false)\s*\}/.exec(
      stackLocals,
    );
  const hasName: Record<string, boolean> = {
    cloudflare: targetMap?.[1] === "true",
    cluster: targetMap?.[2] === "true",
  };
  /** The slugs the stack passes the module for a checkout's project files, as its locals read them. */
  const stackSlugs = (files: { slug: string; deployTarget: string }[]) =>
    files
      .filter((f) => {
        if (!(f.deployTarget in hasName)) throw new Error("no entry: the plan fails");
        return hasName[f.deployTarget];
      })
      .map((f) => f.slug);

  it("reads the project list from the settings repository's checkout, the one list the render and the form read (D-377)", () => {
    // A fixed folder at the repository's root that git ignores, where the workflows check it out.
    expect(checkoutPath).toBe("../../../foreman-projects");
    expect(resolve(STACK, checkoutPath)).toBe(resolve("foreman-projects"));
    expect(
      execFileSync("git", ["check-ignore", "foreman-projects/projects/x.json"], {
        encoding: "utf8",
      }).trim(),
    ).toBe("foreman-projects/projects/x.json");
    // The marker with file(), so a missing checkout fails the plan instead of planning an empty
    // list (O-112), and only schema 1 gives the projects folder.
    expect(stackLocals).toMatch(
      /projects_folder\s*=\s*\{\s*"1"\s*=\s*"\$\{local\.projects_checkout\}\/projects"\s*\}\[tostring\(jsondecode\(file\("\$\{local\.projects_checkout\}\/foreman-projects\.json"\)\)\.schema\)\]/,
    );
    // Each projects/*.json, through fileset() and file().
    expect(stackLocals).toMatch(
      /projects\s*=\s*\[\s*for name in fileset\(local\.projects_folder, "\*\.json"\) :\s*jsondecode\(file\("\$\{local\.projects_folder\}\/\$\{name\}"\)\)\s*\]/,
    );
    expect(stackLocals).toMatch(
      /project_slugs\s*=\s*\[\s*for project in local\.projects : project\.slug\s+if local\.deploy_target_has_name\[project\.deployTarget\]\s*\]/,
    );
    expect(stackCode).not.toMatch(/kubernetes\/settings/);
    expect(edge).toMatch(
      /project_staging\s*=\s*\{\s*domain\s*=\s*local\.project_domain\s+slugs\s*=\s*local\.project_slugs\s*\}/,
    );
    // The receiver's host name the module compares with is the one the stack gives the tunnel.
    expect(edge).toMatch(/hostname\s*=\s*var\.receiver_hostname/);
  });

  it("names only Cloudflare-target projects, and fails on any other target (D-441)", () => {
    expect(targetMap, "the deploy target map").not.toBeNull();
    expect(hasName).toEqual({ cloudflare: true, cluster: false });
    expect(
      stackSlugs([
        { slug: "rehearsal", deployTarget: "cloudflare" },
        { slug: "foreman", deployTarget: "cluster" },
        { slug: "shop-2", deployTarget: "cloudflare" },
      ]),
    ).toEqual(["rehearsal", "shop-2"]);
    expect(() => stackSlugs([{ slug: "x", deployTarget: "Cloudflare" }])).toThrow();
  });

  it("plans the rehearsal fixture's record and route, keyed by host name as before the move", () => {
    const dir = "test/fixtures/foreman-projects/projects";
    const files = readdirSync(dir).map((name) => {
      const result = parseProjectEntry(name, readFileSync(join(dir, name), "utf8"));
      if (!result.ok) throw new Error(result.message);
      return result.entry;
    });
    expect(planned(stackSlugs(files), RECEIVER_HOST)).toEqual({
      records: ["rehearsal.didi.build"],
      routes: [{ pattern: "rehearsal.didi.build/*", script: "rehearsal-staging" }],
    });
    expect(record).toMatch(/for_each\s*=\s*local\.project_hosts\b/);
  });

  it("names each project <slug>.didi.build, the staging address the store records (D-345)", () => {
    expect(domain).toBe("didi.build");
    expect(projectStagingUrl("rehearsal")).toBe(`https://rehearsal.${domain}`);
    const dnsName = /can\(regex\("([^"]+)", var\.project_staging\.domain\)\)/.exec(
      variable,
    )?.[1];
    expect(dnsName).toBeDefined();
    const rule = new RegExp(hclString(dnsName ?? ""));
    expect(rule.test(domain)).toBe(true);
    for (const bad of [
      "",
      "didi",
      "didi.build.",
      "*.didi.build",
      "Didi.build",
      "didi..build",
    ]) {
      expect(rule.test(bad), bad).toBe(false);
    }
  });

  it("makes one proxied record and one Workers route per project, with the exact name, pattern and Worker", () => {
    expect(hosts, "the project_hosts expression").not.toBeNull();
    expect(value).toBe(each);
    expect(record).toMatch(/for_each\s*=\s*local\.project_hosts\b/);
    expect(record).toMatch(/zone_id\s*=\s*var\.settings\["zone_id"\]/);
    expect(record).toMatch(/name\s*=\s*each\.key\b/);
    expect(record).toMatch(/proxied\s*=\s*true\b/);
    // The originless placeholder Cloudflare documents for a proxied record (O-112).
    expect(attrs(record)).toMatchObject({ type: "AAAA", content: "100::" });
    expect(route).toMatch(/for_each\s*=\s*local\.project_hosts\b/);
    expect(route).toMatch(/zone_id\s*=\s*var\.settings\["zone_id"\]/);
    expect(route).toMatch(/depends_on\s*=\s*\[cloudflare_dns_record\.project\]/);
    // The two others are the app's, on the receiver's host name (ADR 0126).
    expect(
      [...allInfra.matchAll(/resource\s+"cloudflare_workers_route"\s+"(\w+)"/g)]
        .map((m) => m[1])
        .sort(),
    ).toEqual(["app", "app_api", "project"]);

    expect(planned(["rehearsal", "shop-2"], RECEIVER_HOST)).toEqual({
      records: ["rehearsal.didi.build", "shop-2.didi.build"],
      routes: [
        { pattern: "rehearsal.didi.build/*", script: "rehearsal-staging" },
        { pattern: "shop-2.didi.build/*", script: "shop-2-staging" },
      ],
    });
    expect(planned([], RECEIVER_HOST)).toEqual({ records: [], routes: [] });
  });

  it("skips a project whose host name is the receiver's, so foreman.didi.build gets no second record and no staging route (D-343)", () => {
    expect(kept, "the kept host is the record's own name").toBe(keyTemplate);
    expect(moduleLocals).toMatch(
      /receiver_hostname\s*=\s*var\.receiver_tunnel == null \? null : lower\(var\.receiver_tunnel\.hostname\)/,
    );
    expect(planned(["foreman", "rehearsal"], RECEIVER_HOST)).toEqual({
      records: ["rehearsal.didi.build"],
      routes: [{ pattern: "rehearsal.didi.build/*", script: "rehearsal-staging" }],
    });
    expect(planned(["foreman"], RECEIVER_HOST)).toEqual({ records: [], routes: [] });
  });

  it("refuses a slug outside the project-slug rule, and a slug listed twice", () => {
    const pattern =
      /condition\s*=\s*alltrue\(\[for slug in try\(var\.project_staging\.slugs, \[\]\) : can\(regex\("([^"]+)", slug\)\)\]\)/.exec(
        variable,
      )?.[1];
    expect(pattern).toBe(PROJECT_SLUG.source);
    const rule = new RegExp(hclString(pattern ?? ""));
    for (const good of ["rehearsal", "shop-2", "a", "0x", "a".repeat(100)]) {
      expect(rule.test(good), good).toBe(true);
    }
    for (const bad of [
      "",
      "Rehearsal",
      "-x",
      "a_b",
      "a.b",
      "a/b",
      "*",
      "a*",
      "a b",
      "a\n",
      "é",
      "rehearsal.didi.build",
      "a".repeat(101),
    ]) {
      expect(rule.test(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(variable).toMatch(
      /condition\s*=\s*length\(distinct\(try\(var\.project_staging\.slugs, \[\]\)\)\) == length\(try\(var\.project_staging\.slugs, \[\]\)\)/,
    );
  });

  it("holds every slug a project file may have to those rules: the entry rule is the narrower one", () => {
    for (const slug of ["rehearsal", "shop-2", "a", "0x", "a-b-c", "a".repeat(47)]) {
      expect(isProjectEntrySlug(slug), slug).toBe(true);
      expect(PROJECT_SLUG.test(slug), slug).toBe(true);
    }
    for (const slug of ["a".repeat(48), "a--b", "x-"]) {
      expect(isProjectEntrySlug(slug), slug).toBe(false);
    }
  });

  it("asks for a Cloudflare token that can edit what the stack makes: tunnels, DNS records and Workers routes (D-357, runbook step 3)", () => {
    const runbook = readFileSync("docs/runbooks/first-hosting.md", "utf8");
    const token = runbook
      .split("\n")
      .find((line) => line.startsWith("- A Cloudflare API token"));
    for (const permission of [
      "Cloudflare One Connector: cloudflared: Edit",
      "DNS: Edit",
      "Workers Routes: Edit",
    ]) {
      expect(token, permission).toContain(permission);
    }
    for (const type of [
      "cloudflare_zero_trust_tunnel_cloudflared",
      "cloudflare_dns_record",
      "cloudflare_workers_route",
    ]) {
      expect(cfCode).toMatch(new RegExp(`resource\\s+"${type}"`));
    }
  });
});

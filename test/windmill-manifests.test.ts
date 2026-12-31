// Seam: Foreman's own Windmill as Kubernetes objects (unit: ADR 0136, D-640 to D-642). Nothing here
// talks to a cluster. What these hold: the data outlives the pod, the server and the claim; the
// database is reachable from its own pod only; and only the tunnel connector may call Windmill.
import { describe, expect, it } from "vitest";

import {
  WINDMILL,
  WINDMILL_DATABASE,
  WINDMILL_NAMESPACE,
  WINDMILL_POOL,
  windmillObjects,
  type WindmillObject,
} from "../infra/kubernetes/windmill.ts";
import { PLATFORM_POOL, platformObjects } from "../infra/kubernetes/platform.ts";
import { NON_PUBLIC_IPV4 } from "../src/adapters/agent-runtime/kubernetes/manifests.ts";

import { filledSettings } from "./admin-workflows-fixture.ts";

type Quantities = { memory?: string; cpu?: string };
const objects = windmillObjects({
  databasePort: 5432,
  clusterDns: { namespace: "kube-system", podLabels: { "k8s-app": "kube-dns" } },
  connector: { namespace: "foreman-platform", podLabels: { app: "cloudflared" } },
});
const ofKind = <K extends WindmillObject["kind"]>(kind: K) =>
  objects.filter((o) => o.kind === kind) as Extract<WindmillObject, { kind: K }>[];
const only = <T>(found: T[]): T => {
  expect(found).toHaveLength(1);
  return found[0] as T;
};
const deployment = only(ofKind("Deployment"));
const pod = deployment.spec.template.spec;
const postgres = only(pod.initContainers);
const containers = [...pod.initContainers, ...pod.containers];

describe("Windmill's data (unit: D-642)", () => {
  it("is on a disk of its own, whose class keeps it when the claim is deleted", () => {
    const claim = only(ofKind("PersistentVolumeClaim"));
    expect(claim.metadata.name).toBe("windmill-database");
    expect(claim.spec).toEqual({
      accessModes: ["ReadWriteOnce"],
      resources: { requests: { storage: "10Gi" } },
      storageClassName: "do-block-storage-retain",
    });
    expect(pod.volumes.filter((v) => "persistentVolumeClaim" in v)).toEqual([
      {
        name: "data",
        persistentVolumeClaim: { claimName: claim.metadata.name, readOnly: false },
      },
    ]);
  });

  it("is where Postgres keeps its files, and no other container sees them", () => {
    expect(
      containers
        .flatMap((c) => c.volumeMounts.map((m) => ({ container: c.name, ...m })))
        .filter((m) => m.name === "data"),
    ).toEqual([
      {
        container: "postgres",
        name: "data",
        mountPath: "/var/lib/postgresql",
        readOnly: false,
      },
    ]);
  });

  it("is never open to two pods at once: one replica, and the old pod stops first", () => {
    expect(deployment.spec.replicas).toBe(1);
    expect(deployment.spec.strategy).toEqual({ type: "Recreate" });
  });

  it("belongs to Postgres's user, set on a new disk only", () => {
    expect(pod.securityContext).toMatchObject({
      fsGroup: postgres.securityContext.runAsUser,
      fsGroupChangePolicy: "OnRootMismatch",
    });
  });
});

describe("Windmill's database (unit: D-641)", () => {
  it("listens on no network address, only on a socket in a folder of this pod", () => {
    expect(postgres.args).toEqual(["-c", "listen_addresses="]);
    expect(postgres.ports).toBeUndefined();
    expect(pod.volumes).toContainEqual({
      name: "socket",
      emptyDir: { sizeLimit: "1Mi" },
    });
    for (const c of containers) {
      expect(c.volumeMounts, c.name).toContainEqual({
        name: "socket",
        mountPath: "/var/run/postgresql",
        readOnly: false,
      });
    }
  });

  it("starts before Windmill and stops after it", () => {
    // An init container with this policy keeps running, and the next one waits for its probe.
    expect(postgres.restartPolicy).toBe("Always");
    expect(postgres.startupProbe?.exec?.command[0]).toBe("pg_isready");
  });

  it("is reached through the socket by every Windmill process, with no password", () => {
    for (const c of pod.containers) {
      const url = c.env.find((e) => e.name === "DATABASE_URL");
      expect(url, c.name).toEqual({
        name: "DATABASE_URL",
        value: "postgres://windmill@localhost/windmill?host=/var/run/postgresql",
      });
    }
  });
});

describe("Windmill's pod (unit: D-640, ADR 0106 section 4)", () => {
  it("is one server and two workers, each running one job at a time", () => {
    const mode = (name: string) =>
      pod.containers.find((c) => c.name === name)?.env.find((e) => e.name === "MODE");
    expect(pod.containers.map((c) => c.name)).toEqual([
      "server",
      "worker-1",
      "worker-2",
    ]);
    expect(mode("server")).toEqual({ name: "MODE", value: "server" });
    expect(mode("worker-2")).toEqual({ name: "MODE", value: "worker" });
  });

  it("runs on the platform's server and gives way to the services there (D-675)", () => {
    expect(WINDMILL_POOL).toEqual(PLATFORM_POOL);
    expect(pod.nodeSelector).toEqual({ "foreman/pool": "platform" });
    const priority = only(ofKind("PriorityClass"));
    expect(pod.priorityClassName).toBe(priority.metadata.name);
    expect(priority).toMatchObject({
      value: -10,
      globalDefault: false,
      preemptionPolicy: "Never",
    });
  });

  it("shares a 4 GB server: it and the services ask for less than its pods may have, and its limits fit in what the services leave", () => {
    const MEASURED = { server: 3830, inUseWithoutWindmill: 1930 }; // MB, December 28 to 31.
    const services = platformObjects(filledSettings().platform, []).flatMap((o) =>
      o.kind === "Deployment" ? o.spec.template.spec.containers : [],
    );
    const total = (
      of: { resources: { requests: Quantities; limits: Quantities } }[],
      part: "requests" | "limits",
      kind: "memory" | "cpu",
    ) =>
      of
        .map(({ resources }) => {
          const [, amount, unit] =
            /^(\d+)(Mi|m)?$/.exec(resources[part][kind] ?? "") ?? [];
          expect(amount, `${part} ${kind}`).toBeDefined();
          return Number(amount) * (kind === "cpu" && unit !== "m" ? 1000 : 1);
        })
        .reduce((a, b) => a + b, 0);
    expect(services).toHaveLength(8);
    expect(
      total([...services, ...containers], "requests", "memory"),
    ).toBeLessThanOrEqual(1536);
    expect(total(containers, "limits", "memory") * 1.048576).toBeLessThan(
      MEASURED.server - MEASURED.inUseWithoutWindmill,
    );
    // The processor's shares when both want it: the services get four times Windmill's.
    expect(total(services, "requests", "cpu")).toBe(
      4 * total(containers, "requests", "cpu"),
    );
  });

  it("pins each image by version and digest, the free edition of Windmill", () => {
    for (const c of containers)
      expect(c.image, c.name).toMatch(/:[\w.-]+@sha256:[0-9a-f]{64}$/);
    expect(WINDMILL.image).toMatch(/^ghcr\.io\/windmill-labs\/windmill:/);
    expect(WINDMILL_DATABASE.image).toMatch(/^docker\.io\/library\/postgres:18\./);
  });

  it("is hardened as every other pod, and mounts no cluster token", () => {
    expect(pod).toMatchObject({
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      hostNetwork: false,
      hostPID: false,
      hostIPC: false,
    });
    for (const c of containers) {
      expect(c.securityContext, c.name).toMatchObject({
        runAsNonRoot: true,
        readOnlyRootFilesystem: true,
        allowPrivilegeEscalation: false,
        privileged: false,
        capabilities: { drop: ["ALL"] },
      });
      expect(c.securityContext.runAsUser, c.name).toBeGreaterThan(0);
    }
  });

  it("gives every mount a volume, and each process its own scratch folder", () => {
    const volumes = pod.volumes.map((v) => v.name);
    const scratch = containers.map(
      (c) => c.volumeMounts.find((m) => m.mountPath === "/tmp")?.name,
    );
    expect(new Set(scratch).size).toBe(containers.length);
    for (const c of containers)
      for (const m of c.volumeMounts) expect(volumes, c.name).toContain(m.name);
  });
});

describe("Windmill's namespace (unit: ADR 0136)", () => {
  it("is its own, with Pod Security Admission restricted", () => {
    const namespace = only(ofKind("Namespace"));
    expect(namespace.metadata.name).toBe("foreman-windmill");
    expect(namespace.metadata.labels).toMatchObject({
      "pod-security.kubernetes.io/enforce": "restricted",
    });
    for (const o of objects.filter(
      ({ kind }) => kind !== "Namespace" && kind !== "PriorityClass",
    ))
      expect(o.metadata).toMatchObject({ namespace: WINDMILL_NAMESPACE });
  });

  it("lets only the tunnel connector in, on Windmill's port, and out only to cluster DNS and to 443 and the database port on public addresses", () => {
    const policies = ofKind("NetworkPolicy");
    expect(policies.map((p) => p.metadata.name)).toEqual(["default-deny", "windmill"]);
    for (const p of policies) expect(p.spec.policyTypes).toEqual(["Ingress", "Egress"]);
    expect(policies[0]?.spec).toMatchObject({
      podSelector: {},
      ingress: [],
      egress: [],
    });
    expect(policies[1]?.spec.ingress).toEqual([
      {
        from: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "foreman-platform" },
            },
            podSelector: { matchLabels: { app: "cloudflared" } },
          },
        ],
        ports: [{ protocol: "TCP", port: 8000 }],
      },
    ]);
    expect(policies[1]?.spec.podSelector).toEqual({ matchLabels: { app: "windmill" } });
    const [dns, outside, ...rest] = policies[1]?.spec.egress ?? [];
    expect(rest).toEqual([]);
    expect(dns?.to).toEqual([
      {
        namespaceSelector: {
          matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
        },
        podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
      },
    ]);
    expect(outside).toEqual({
      to: [{ ipBlock: { cidr: "0.0.0.0/0", except: [...NON_PUBLIC_IPV4] } }],
      ports: [
        { protocol: "TCP", port: 443 },
        { protocol: "TCP", port: 5432 },
      ],
    });
  });
});

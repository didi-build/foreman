// Foreman's own Windmill (ADR 0136, D-638 to D-642): the free edition, on the platform's server and
// in its own namespace, as data. `render.ts` prints these objects with the platform's.
//
// One pod holds all of it: Postgres, Windmill's server and its workers. They talk to the database
// over a Unix socket in a folder only that pod has, and Postgres listens on no network address, so
// the database needs no password and nothing outside the pod can reach it (D-641). Kubernetes
// starts the containers in order: Postgres first, then Windmill once Postgres answers, and it
// stops Postgres last.
//
// Everything worth keeping is on one disk, the `windmill-database` claim (D-642). Its class keeps
// the disk when the claim is deleted, and Kubernetes attaches the same disk again when the server
// or the pod is replaced. One pod at a time may use it, so an update stops the old pod first and
// Windmill is away for about a minute.
//
// The chat runs on the same server and comes first (D-675). Two jobs run at once and the rest wait in
// Windmill's queue. Its memory limits together fit in what the platform's services leave. When both
// want the processor, the services get four times its share. When the server is short of memory,
// Kubernetes takes it from Windmill first.
//
// Only the tunnel connector may call this pod, on Windmill's port (D-645). Its jobs reach cluster DNS, 443 and the database port
// on public addresses, as they do on Windmill Cloud, and nothing inside the cluster.
import {
  AGENTS_POOL,
  NON_PUBLIC_IPV4,
} from "../../src/adapters/agent-runtime/kubernetes/manifests.ts";
import { LABEL_MANAGED_BY } from "../../src/adapters/agent-runtime/kubernetes/names.ts";
import type {
  EnvVar,
  Labels,
  LabelSelector,
  Namespace,
  NetworkPolicy,
  PersistentVolumeClaim,
  Resources,
  SecurityContext,
  Service,
  Volume,
  VolumeMount,
} from "../../src/adapters/agent-runtime/kubernetes/objects.ts";

const MANAGED_BY_INFRA = "foreman-infra";

export const WINDMILL_NAMESPACE = "foreman-windmill";

/** The node pool Windmill runs on: the platform's (D-675). */
export const WINDMILL_POOL = { key: AGENTS_POOL.key, value: "platform" } as const;

export const WINDMILL = {
  name: "windmill",
  port: 8000,
  podLabels: { app: "windmill" },
  /** How many jobs run at once: a Windmill worker runs one at a time. */
  workers: 2,
  /** The image's own non-root user. */
  user: 1000,
  /** Windmill 1.924.3, the free edition, index digest read from GitHub's registry on 2027-01-02. */
  image:
    "ghcr.io/windmill-labs/windmill:1.924.3@sha256:cc8ce0e6d062c2861763036df172e918c4f0c6694314acee33bb23b1cb6cd295",
} as const;

export const WINDMILL_DATABASE = {
  name: "postgres",
  /** The `postgres` user of the image. */
  user: 999,
  /**
   * Postgres 18.7, index digest read from Docker Hub on 2026-12-28. A minor version may be raised
   * here. A new major version cannot read the old one's files: it needs a dump and a restore.
   */
  image:
    "docker.io/library/postgres:18.7-trixie@sha256:6ffe8a1f493d046f17c6ba72238347d9b9c63bf90d1dd385ecee394942eaf8bc",
  /** The database and its owner. */
  database: "windmill",
  claim: "windmill-database",
  /** DigitalOcean's class that keeps the disk when its claim is deleted. */
  storageClass: "do-block-storage-retain",
  size: "10Gi",
  /** Where the image keeps its data, in a folder for its major version. */
  mountPath: "/var/lib/postgresql",
  /** The folder of Postgres's socket, shared by the pod's containers. */
  socketPath: "/var/run/postgresql",
} as const;

/** Below every other pod's priority, which is 0, and never taking another pod's place (D-675). */
export const WINDMILL_PRIORITY = "foreman-windmill";

export interface PriorityClass {
  apiVersion: "scheduling.k8s.io/v1";
  kind: "PriorityClass";
  metadata: { name: string; labels: Labels; namespace?: undefined };
  value: number;
  globalDefault: false;
  preemptionPolicy: "Never";
  description: string;
}

export interface WindmillSettings {
  /** The tunnel connector's pods, the only ones that may call Windmill. */
  connector: { namespace: string; podLabels: Labels };
  /** The database port that the flows' own store uses on public addresses. */
  databasePort: number;
  clusterDns: { namespace: string; podLabels: Labels };
}

interface Probe {
  httpGet?: { path: string; port: number };
  exec?: { command: string[] };
  periodSeconds: number;
  failureThreshold?: number;
}

export interface WindmillContainer {
  name: string;
  image: string;
  imagePullPolicy: "IfNotPresent";
  /** On an init container: it keeps running beside the pod's containers, and stops after them. */
  restartPolicy?: "Always";
  args?: string[];
  env: EnvVar[];
  ports?: { name: string; containerPort: number; protocol: "TCP" }[];
  startupProbe?: Probe;
  readinessProbe?: Probe;
  livenessProbe?: Probe;
  resources: Resources;
  securityContext: SecurityContext;
  volumeMounts: VolumeMount[];
}

export interface WindmillDeployment {
  apiVersion: "apps/v1";
  kind: "Deployment";
  metadata: { name: string; namespace: string; labels: Labels };
  spec: {
    replicas: 1;
    /** The disk takes one pod at a time, so the old pod stops before the new one starts. */
    strategy: { type: "Recreate" };
    selector: LabelSelector;
    template: {
      metadata: { labels: Labels };
      spec: {
        automountServiceAccountToken: false;
        enableServiceLinks: false;
        hostNetwork: false;
        hostPID: false;
        hostIPC: false;
        terminationGracePeriodSeconds: number;
        nodeSelector: Labels;
        priorityClassName: string;
        securityContext: {
          runAsNonRoot: true;
          fsGroup: number;
          fsGroupChangePolicy: "OnRootMismatch";
          seccompProfile: { type: "RuntimeDefault" };
        };
        initContainers: WindmillContainer[];
        containers: WindmillContainer[];
        volumes: Volume[];
      };
    };
  };
}

export type WindmillObject =
  | Namespace
  | NetworkPolicy
  | PersistentVolumeClaim
  | PriorityClass
  | Service
  | WindmillDeployment;

const labels = (): Labels => ({ [LABEL_MANAGED_BY]: MANAGED_BY_INFRA });

const secured = (user: number): SecurityContext => ({
  runAsNonRoot: true,
  runAsUser: user,
  runAsGroup: user,
  readOnlyRootFilesystem: true,
  allowPrivilegeEscalation: false,
  privileged: false,
  capabilities: { drop: ["ALL"] },
  seccompProfile: { type: "RuntimeDefault" },
});

const SOCKET: VolumeMount = {
  name: "socket",
  mountPath: WINDMILL_DATABASE.socketPath,
  readOnly: false,
};

/** Postgres, over its socket only. */
function database(): WindmillContainer {
  const { name, image, user, mountPath } = WINDMILL_DATABASE;
  const answers = {
    exec: { command: ["pg_isready", "--username", WINDMILL_DATABASE.database] },
  };
  return {
    name,
    image,
    imagePullPolicy: "IfNotPresent",
    restartPolicy: "Always",
    // No network address: the socket is the only way in.
    args: ["-c", "listen_addresses="],
    env: [
      { name: "POSTGRES_USER", value: WINDMILL_DATABASE.database },
      { name: "POSTGRES_DB", value: WINDMILL_DATABASE.database },
      // The image asks for a password or for this. Only this pod's containers see the socket.
      { name: "POSTGRES_HOST_AUTH_METHOD", value: "trust" },
    ],
    // Up to ten minutes to start: after a crash Postgres first replays its log.
    startupProbe: { ...answers, periodSeconds: 2, failureThreshold: 300 },
    livenessProbe: { ...answers, periodSeconds: 30, failureThreshold: 5 },
    resources: {
      requests: { cpu: "50m", memory: "128Mi", "ephemeral-storage": "64Mi" },
      limits: { cpu: "1", memory: "384Mi", "ephemeral-storage": "256Mi" },
    },
    securityContext: secured(user),
    volumeMounts: [
      { name: "data", mountPath, readOnly: false },
      SOCKET,
      { name: "postgres-tmp", mountPath: "/tmp", readOnly: false },
    ],
  };
}

/** One Windmill process, the server or a worker, with its own scratch folder. */
function windmill(
  name: string,
  mode: "server" | "worker",
  parts: Pick<WindmillContainer, "resources"> &
    Partial<Pick<WindmillContainer, "ports" | "readinessProbe" | "livenessProbe">>,
): WindmillContainer {
  const { database: db, socketPath } = WINDMILL_DATABASE;
  return {
    name,
    image: WINDMILL.image,
    imagePullPolicy: "IfNotPresent",
    env: [
      { name: "MODE", value: mode },
      // No password: the socket's folder is this pod's own.
      {
        name: "DATABASE_URL",
        value: `postgres://${db}@localhost/${db}?host=${socketPath}`,
      },
      { name: "JSON_FMT", value: "true" },
      { name: "HOME", value: "/tmp" },
      // The search over Windmill's public script library, which Foreman does not use.
      { name: "DISABLE_EMBEDDING", value: "true" },
    ],
    ...parts,
    securityContext: secured(WINDMILL.user),
    volumeMounts: [SOCKET, { name: `${name}-tmp`, mountPath: "/tmp", readOnly: false }],
  };
}

/** Everything in Windmill's namespace, in apply order. */
export function windmillObjects(settings: WindmillSettings): WindmillObject[] {
  const metadata = (name: string) => ({
    name,
    namespace: WINDMILL_NAMESPACE,
    labels: labels(),
  });
  const policy = (
    name: string,
    podLabels: Labels | undefined,
    ingress: NetworkPolicy["spec"]["ingress"],
    egress: NetworkPolicy["spec"]["egress"],
  ): NetworkPolicy => ({
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: metadata(name),
    spec: {
      podSelector: podLabels ? { matchLabels: { ...podLabels } } : {},
      policyTypes: ["Ingress", "Egress"],
      ingress,
      egress,
    },
  });
  const workers = Array.from({ length: WINDMILL.workers }, (_, i) => `worker-${i + 1}`);
  const alive = { httpGet: { path: "/api/version", port: WINDMILL.port } };

  return [
    {
      apiVersion: "v1",
      kind: "Namespace",
      metadata: {
        name: WINDMILL_NAMESPACE,
        labels: {
          ...labels(),
          "pod-security.kubernetes.io/enforce": "restricted",
          "pod-security.kubernetes.io/audit": "restricted",
          "pod-security.kubernetes.io/warn": "restricted",
        },
      },
    },
    {
      apiVersion: "scheduling.k8s.io/v1",
      kind: "PriorityClass",
      metadata: { name: WINDMILL_PRIORITY, labels: labels() },
      value: -10,
      globalDefault: false,
      preemptionPolicy: "Never",
      description:
        "Foreman's own Windmill gives way to the platform's services (D-675).",
    },
    policy("default-deny", undefined, [], []),
    policy(
      WINDMILL.name,
      WINDMILL.podLabels,
      [
        {
          from: [
            {
              namespaceSelector: {
                matchLabels: {
                  "kubernetes.io/metadata.name": settings.connector.namespace,
                },
              },
              podSelector: { matchLabels: { ...settings.connector.podLabels } },
            },
          ],
          ports: [{ protocol: "TCP", port: WINDMILL.port }],
        },
      ],
      [
        {
          to: [
            {
              namespaceSelector: {
                matchLabels: {
                  "kubernetes.io/metadata.name": settings.clusterDns.namespace,
                },
              },
              podSelector: { matchLabels: { ...settings.clusterDns.podLabels } },
            },
          ],
          ports: [
            { protocol: "UDP", port: 53 },
            { protocol: "TCP", port: 53 },
          ],
        },
        {
          to: [{ ipBlock: { cidr: "0.0.0.0/0", except: [...NON_PUBLIC_IPV4] } }],
          ports: [
            { protocol: "TCP", port: 443 },
            { protocol: "TCP", port: settings.databasePort },
          ],
        },
      ],
    ),
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: metadata(WINDMILL_DATABASE.claim),
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: { requests: { storage: WINDMILL_DATABASE.size } },
        storageClassName: WINDMILL_DATABASE.storageClass,
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: metadata(WINDMILL.name),
      spec: {
        type: "ClusterIP",
        selector: { ...WINDMILL.podLabels },
        ports: [
          {
            name: "http",
            protocol: "TCP",
            port: WINDMILL.port,
            targetPort: WINDMILL.port,
          },
        ],
      },
    },
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: metadata(WINDMILL.name),
      spec: {
        replicas: 1,
        strategy: { type: "Recreate" },
        selector: { matchLabels: { ...WINDMILL.podLabels } },
        template: {
          metadata: { labels: { ...WINDMILL.podLabels, ...labels() } },
          spec: {
            automountServiceAccountToken: false,
            enableServiceLinks: false,
            hostNetwork: false,
            hostPID: false,
            hostIPC: false,
            // Time for the running jobs to end, then for Postgres to close its files.
            terminationGracePeriodSeconds: 180,
            nodeSelector: { [WINDMILL_POOL.key]: WINDMILL_POOL.value },
            priorityClassName: WINDMILL_PRIORITY,
            securityContext: {
              runAsNonRoot: true,
              // The disk belongs to Postgres. Set once, on a new disk: Postgres refuses to start
              // when its files are opened up to a group on every start.
              fsGroup: WINDMILL_DATABASE.user,
              fsGroupChangePolicy: "OnRootMismatch",
              seccompProfile: { type: "RuntimeDefault" },
            },
            initContainers: [database()],
            containers: [
              windmill("server", "server", {
                ports: [
                  { name: "http", containerPort: WINDMILL.port, protocol: "TCP" },
                ],
                readinessProbe: { ...alive, periodSeconds: 10 },
                // Up to ten minutes: an update first changes the database.
                livenessProbe: { ...alive, periodSeconds: 30, failureThreshold: 20 },
                resources: {
                  requests: {
                    cpu: "50m",
                    memory: "128Mi",
                    "ephemeral-storage": "64Mi",
                  },
                  limits: { cpu: "1", memory: "384Mi", "ephemeral-storage": "1Gi" },
                },
              }),
              ...workers.map((name) =>
                windmill(name, "worker", {
                  resources: {
                    requests: {
                      cpu: "50m",
                      memory: "128Mi",
                      "ephemeral-storage": "256Mi",
                    },
                    // A job used at most 318 MB in December, and the worker itself about 60.
                    limits: { cpu: "1", memory: "512Mi", "ephemeral-storage": "2Gi" },
                  },
                }),
              ),
            ],
            volumes: [
              {
                name: "data",
                persistentVolumeClaim: {
                  claimName: WINDMILL_DATABASE.claim,
                  readOnly: false,
                },
              },
              { name: "socket", emptyDir: { sizeLimit: "1Mi" } },
              { name: "postgres-tmp", emptyDir: { sizeLimit: "64Mi" } },
              { name: "server-tmp", emptyDir: { sizeLimit: "1Gi" } },
              ...workers.map((name) => ({
                name: `${name}-tmp`,
                emptyDir: { sizeLimit: "2Gi" },
              })),
            ],
          },
        },
      },
    },
  ];
}

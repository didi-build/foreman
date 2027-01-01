// The platform namespace on the cluster's platform pool (ADR 0106 section 1, D-193, D-195), as
// data: the state API, the GitHub receiver, the Cloudflare Tunnel connector, the shared Windmill
// egress proxy (D-284, D-328), the run watcher (D-330) and the app's service with its own egress
// proxy (ADR 0126), their Services, and default-deny network policies with these narrow openings:
//
// - the agents' egress proxy pods (and nothing else in agent namespaces) reach the state API port;
// - the tunnel connector reaches the receiver port, the app service's port and the state API's
//   public port (which serves only the planning chat's routes under `/api`, D-271, D-282, D-343,
//   src/api/public.ts), and Cloudflare on 443;
// - the state API and the receiver reach cluster DNS, the database port on public addresses and
//   the Windmill proxy's port, and nothing on 443;
// - the run watcher reaches cluster DNS, the Kubernetes API server's own address and port, and the
//   Windmill proxy's port, and takes no traffic in;
// - the app's service reaches cluster DNS, the database port on public addresses and its own proxy,
//   which accepts only that pod and lets through Google's two sign-in addresses (D-580, D-581);
// - the Windmill proxy accepts only the state API, the receiver and the run watcher, and reaches DNS and 443 on public addresses.
//   Network policies match addresses, not names, so the proxy is what holds the calls to
//   Windmill's host name: it is the agents' egress proxy image with that one host allowed, no
//   model provider, no state API route and no credential, and it never decrypts the tunnel.
//
// The run watcher is the only pod here with a ServiceAccount token: its own, which RBAC lets get,
// list and watch Jobs in agent namespaces and nothing else (src/adapters/agent-runtime/kubernetes/
// namespace.ts). It has no database access.
//
// Written as typed objects like the agent namespace objects of slice 3, so the same constants
// (pool labels, Service names, ports) are shared and tested together. `render.ts` prints them, and
// the Platform workflow applies them once Didi approves (D-339, D-340). No Secret is declared
// here: Secrets are referenced by name only and created by the workflow's cluster Secrets job.
import {
  AGENTS_POOL,
  NON_PUBLIC_IPV4,
  type KubernetesRunSettings,
} from "../../src/adapters/agent-runtime/kubernetes/manifests.ts";
import {
  PLATFORM_NAMESPACE,
  RUN_WATCHER_SERVICE_ACCOUNT,
} from "../../src/adapters/agent-runtime/kubernetes/namespace.ts";
import {
  LABEL_COMPONENT,
  LABEL_MANAGED_BY,
  LABEL_PROJECT,
  agentNamespace,
} from "../../src/adapters/agent-runtime/kubernetes/names.ts";
import type {
  EnvVar,
  Labels,
  LabelSelector,
  Namespace,
  NetworkPolicy,
  NetworkPolicyPeer,
  PodSecurityContext,
  Resources,
  SecurityContext,
  Service,
  ServiceAccount,
  Volume,
  VolumeMount,
} from "../../src/adapters/agent-runtime/kubernetes/objects.ts";
import { APP_WINDMILL_TOKEN_PATH } from "../../src/adapters/windmill/app-flows.ts";
import { chatKeyPath } from "../../src/app-server/chat-model.ts";
import { GOOGLE_KEYS_URL, GOOGLE_TOKEN_URL } from "../../src/app-server/google.ts";
import { CHAT_PROVIDERS } from "../../src/core/chat-run.ts";
import {
  ANDROID_CERTIFICATE_ENV,
  APP_ORIGIN_ENV,
  MODEL_PROXY_ENV,
  WINDMILL_PROXY_ENV,
  CERTIFICATE_SHA256,
  GOOGLE_ACCOUNT_ID_PATH,
  GOOGLE_CLIENT_ID_PATH,
  GOOGLE_CLIENT_SECRET_PATH,
} from "../../src/app-server/settings.ts";
import { WEBHOOK_PATH } from "../../src/github-receiver/handler.ts";
import { PLANNING_TOKEN_SHA256_PATH } from "../../src/api/auth.ts";
import {
  WINDMILL_ENV,
  parseWindmillHost,
  parseWindmillWorkspace,
} from "../../src/adapters/windmill/client.ts";
import { WINDMILL_PLAN_APPROVAL_TOKEN_PATH } from "../../src/adapters/windmill/plan-approval-flow.ts";
import { RECEIVER_WINDMILL_TOKEN_PATH } from "../../src/adapters/windmill/receiver-flows.ts";
import { RUN_WATCHER_WINDMILL_TOKEN_PATH } from "../../src/adapters/windmill/run-watcher-flows.ts";
import { RUN_WATCHER_ENV } from "../../src/run-watcher/settings.ts";
import { secretEnvName } from "../../src/service-kit/config.ts";
import { WINDMILL, WINDMILL_NAMESPACE } from "./windmill.ts";

export { PLATFORM_NAMESPACE };
const MANAGED_BY_INFRA = "foreman-infra";

/** The platform pool's node label (D-193). The DigitalOcean module sets the same pair. */
export const PLATFORM_POOL = { key: AGENTS_POOL.key, value: "platform" } as const;

/** Every platform service listens on PORT 8080 (ADR 0111) and serves GET /health. */
const SERVICE_PORT = 8080;

export const STATE_API = {
  name: "state-api",
  port: SERVICE_PORT,
  podLabels: { app: "state-api" },
} as const;

/**
 * The state API's public port (D-271): its own Service, so the tunnel's route can only ever reach
 * this port, which serves the planning chat's routes and nothing else (src/api/public.ts, D-282).
 */
export const STATE_API_PUBLIC = {
  name: "state-api-public",
  port: 8081,
  podLabels: STATE_API.podLabels,
  /**
   * The tunnel's path pattern for this Service (D-271, D-282): exactly `/api/plans` and the three
   * planning reads under `/api` (D-343), with the state API's own slug rule (src/api/routes.ts).
   * The tunnel cannot match the method; the public port checks it.
   */
  tunnelPath:
    "^/api/(plans|planning/projects/[a-z0-9][a-z0-9-]{0,99}/(submissions|feedback|accepted))$",
} as const;

export const RECEIVER = {
  name: "github-receiver",
  port: SERVICE_PORT,
  podLabels: { app: "github-receiver" },
  webhookPath: WEBHOOK_PATH,
} as const;

/**
 * The shared Windmill egress proxy (D-284, D-328): one pod that carries the state API's and the
 * receiver's calls to Windmill, from the same image as the agents' egress proxies
 * (src/egress-proxy/). Not a container in each service's pod: a network policy applies to the
 * whole pod, so the service itself could then reach 443 past it. If it is down, both services'
 * starts fail and the reconcile pass opens or captures later. It can run as several replicas
 * behind this one Service when usage grows.
 */
export const WINDMILL_PROXY = {
  name: "windmill-proxy",
  port: SERVICE_PORT,
  podLabels: { app: "windmill-proxy" },
} as const;

/**
 * The run watcher (D-330): it watches the agent namespaces' run Jobs and starts the run-end flow
 * when one stops. No Service: nothing calls it. Its port serves /health for the kubelet only.
 */
export const RUN_WATCHER = {
  name: "run-watcher",
  port: SERVICE_PORT,
  podLabels: { app: "run-watcher" },
  serviceAccount: RUN_WATCHER_SERVICE_ACCOUNT,
  /** The API server's in-cluster name, which its certificate carries. */
  apiServer: "https://kubernetes.default.svc",
} as const;

/** The app's service (ADR 0126): the tunnel brings it the app's requests under `/api/app`. */
export const APP_SERVER = {
  name: "app-server",
  port: SERVICE_PORT,
  podLabels: { app: "app-server" },
  /** The tunnel's path pattern for this Service: exactly its routes (src/app-server/handler.ts). */
  tunnelPath:
    "^/api/app/(session|workspace|messages(/try-again)?|drawings(/pick)?|works/(build|start-anyway)|projects/create|team-guide|requests/answer|closures|settings|models|sign-out|passkeys(/(options|remove))?|sign-in/(google(/callback)?|android(/session)?|passkey(/options)?))$",
} as const;

/**
 * The app service's own egress proxy (ADR 0126, D-328): the same image as the Windmill proxy, with
 * Google's two sign-in addresses allowed and nothing else. Its own, so that neither list grows with
 * the other's needs.
 */
export const GOOGLE_PROXY = {
  name: "google-proxy",
  port: SERVICE_PORT,
  podLabels: { app: "google-proxy" },
  hosts: [GOOGLE_TOKEN_URL, GOOGLE_KEYS_URL].map((url) => new URL(url).hostname),
} as const;

/** The provider the chat's model is on (ADR 0128): the one its route names (migration 0054). */
const CHAT_PROVIDER = "deepinfra";

/**
 * The chat's way to its model (ADR 0128, D-595): the same image again, which adds the model's key.
 * Its own, so that a missing key stops the chat and not the sign-in.
 */
export const CHAT_PROXY = {
  name: "chat-proxy",
  port: SERVICE_PORT,
  podLabels: { app: "chat-proxy" },
  provider: {
    name: CHAT_PROVIDER,
    upstream: CHAT_PROVIDERS[CHAT_PROVIDER].upstream,
    credential: "x-api-key",
    secretPath: chatKeyPath(CHAT_PROVIDER),
  },
} as const;

/**
 * The proxy counts model requests over its own life, as an agent run's proxy does over its run.
 * This one serves the chat for as long as it stays up, so the count must never end it. What holds
 * the chat's cost is the limit on each turn and on the turns for one message.
 */
const CHAT_MODEL_REQUESTS = 1_000_000;

/** The tunnel connector (D-195). Its metrics port serves /ready for the kubelet only. */
export const CLOUDFLARED = {
  name: "cloudflared",
  podLabels: { app: "cloudflared" },
  metricsPort: 2000,
  /** The official image runs as this non-root user. */
  user: 65532,
  /** cloudflare/cloudflared 2026.10.0, multi-arch index digest read from Docker Hub on 2026-10-31. */
  image:
    "docker.io/cloudflare/cloudflared:2026.10.0@sha256:9b49eed8f62806d5d45ddf59ecefb5710429598ea6d3fcccd2af938f621b2b07",
} as const;

/**
 * Secrets the platform pods read, by name and key. The Platform workflow's cluster Secrets job
 * creates each one from the `platform` environment's secrets (.github/scripts/cluster-secrets.sh,
 * docs/runbooks/first-hosting.md). Nothing in this repo holds a value.
 */
export const PLATFORM_SECRETS = {
  stateApiDatabase: { name: "state-api-database", key: "url" },
  receiverDatabase: { name: "github-receiver-database", key: "url" },
  receiverWebhookSecret: { name: "github-receiver-webhook-secret", key: "value" },
  tunnelToken: { name: "cloudflared-tunnel-token", key: "token" },
  /**
   * The SHA-256 of the planning chat's token (D-266). Optional: the state API starts without it
   * and then accepts no planning token, until Didi creates the credential at first hosting.
   */
  stateApiPlanningToken: { name: "state-api-planning-token", key: "sha256" },
  /**
   * The state API's Windmill credential that can start only the plan-approval flow (D-273).
   * Optional: without it the start is refused and the reconcile pass opens the request.
   */
  stateApiWindmillToken: {
    name: "state-api-windmill-plan-approval-token",
    key: "token",
  },
  /**
   * The receiver's Windmill token that can start only its flows (D-291, RECEIVER_FLOW_PATHS).
   * Optional: without it the start is refused and the reconcile pass captures.
   */
  receiverWindmillToken: { name: "github-receiver-windmill-token", key: "token" },
  /**
   * The run watcher's Windmill token that can start only `f/foreman/record_run_end` (D-330,
   * RUN_WATCHER_FLOW_PATHS). Optional: without it the watcher starts nothing and the reconcile
   * pass records the ends.
   */
  runWatcherWindmillToken: { name: "run-watcher-windmill-token", key: "token" },
  /** The app service's login in the factory_app role, and its Google client (ADR 0126). */
  appServerDatabase: { name: "app-server-database", key: "url" },
  appServerGoogleClientId: { name: "app-server-google-client-id", key: "value" },
  appServerGoogleClientSecret: {
    name: "app-server-google-client-secret",
    key: "value",
  },
  /**
   * The one Google account that may sign in (D-581). Optional: without it the service refuses
   * everyone and shows Didi the id to store.
   */
  appServerGoogleAccountId: { name: "app-server-google-account-id", key: "value" },
  /**
   * The app service's Windmill token that can start only the build flow (ADR 0129). Optional:
   * without it the reconcile pass starts the build.
   */
  appServerWindmillToken: { name: "app-server-windmill-token", key: "token" },
  /** The key of the chat's model (ADR 0128). Until it is there, `chat-proxy` waits for it. */
  chatModelKey: { name: "chat-proxy-model-key", key: "value" },
} as const;

/** The receiver's webhook secret path (src/github-receiver/main.ts). */
const RECEIVER_WEBHOOK_SECRET_PATH = "platform/github/runner-webhook-secret";

/** The in-cluster address of a platform Service. */
export function serviceUrl(service: { name: string; port: number }): string {
  return `http://${service.name}.${PLATFORM_NAMESPACE}.svc.cluster.local:${service.port}`;
}

/**
 * The state API part of the runner's Kubernetes settings (D-195). The egress proxy's route and its
 * NetworkPolicy must point exactly here, or the state API's ingress policy refuses them.
 */
export function stateApiRunSettings(): KubernetesRunSettings["stateApi"] {
  return {
    upstream: serviceUrl(STATE_API),
    namespace: PLATFORM_NAMESPACE,
    podLabels: { ...STATE_API.podLabels },
    podPort: STATE_API.port,
  };
}

/** Settings for the platform objects. Not secret; reviewed in infra/kubernetes/settings/. */
export interface PlatformSettings {
  /**
   * The state API, receiver, run watcher and app service images, and the egress proxy image the agent runs use
   * (the runner's `proxyImage`), each pinned by digest (ADR 0111).
   */
  images: {
    stateApi: string;
    receiver: string;
    egressProxy: string;
    runWatcher: string;
    appServer: string;
  };
  /** The numeric user of the Node service images (`node` is 1000). Never 0. */
  serviceUser: number;
  resources: {
    stateApi: Resources;
    receiver: Resources;
    cloudflared: Resources;
    windmillProxy: Resources;
    runWatcher: Resources;
    appServer: Resources;
    googleProxy: Resources;
    chatProxy: Resources;
  };
  /**
   * Where the state API, the receiver and the run watcher start their flows (D-283, D-291,
   * D-330): the Windmill host, the one host the Windmill proxy allows, and the workspace id. Plain
   * settings, not secrets.
   */
  windmill: { host: string; workspace: string };
  receiver: {
    developerAppLogin: string;
    designerAppLogin: string;
    runnerAppSlug: string;
  };
  app: {
    /** The app's own host name (D-395), whose `https` address the app's service answers on. */
    host: string;
    /**
     * The SHA-256 fingerprint of the Android app's signing certificate, so its passkeys are
     * accepted (ADR 0126 slice 3c). Public. Left out until the app is signed.
     */
    androidCertificate?: string;
  };
  /**
   * The database's TCP port. Default: Supabase's session pooler on 5432 (session mode, because the
   * store uses transactions and advisory locks; reachable over IPv4, unlike the direct host). Only
   * the state API, the receiver and the app's service may reach it, on public addresses.
   */
  databasePort?: number;
  /** Cluster DNS, as for the agents' proxies. */
  clusterDns: { namespace: string; podLabels: Labels };
  /**
   * Where the run watcher reaches the Kubernetes API server (D-330): the address or addresses and
   * the port the `kubernetes` Service in `default` sends to, as its EndpointSlice lists them.
   * Network policies see that address, not the Service's, so the watcher's policy allows exactly
   * these and nothing else. The settings file leaves them out (runbook step 7): the Platform
   * workflow renders the placeholder 192.0.2.1 on port 443, and each of its jobs that holds the
   * cluster credential reads the real ones from the cluster and puts them into its own copy of
   * the objects, so no public log, summary or artifact shows them (D-349). Not secrets.
   */
  kubernetesApi: { addresses: string[]; port: number };
}

export interface ContainerProbe {
  httpGet: { path: string; port: number };
  periodSeconds: number;
}

export interface PlatformContainer {
  name: string;
  image: string;
  imagePullPolicy: "IfNotPresent";
  args?: string[];
  env: EnvVar[];
  ports: { name: string; containerPort: number; protocol: "TCP" }[];
  readinessProbe: ContainerProbe;
  livenessProbe: ContainerProbe;
  resources: Resources;
  securityContext: SecurityContext;
  volumeMounts: VolumeMount[];
}

export interface PlatformPodSpec {
  /** True only for the run watcher's pod, with its own ServiceAccount (D-330). */
  automountServiceAccountToken: boolean;
  serviceAccountName?: string;
  enableServiceLinks: false;
  hostNetwork: false;
  hostPID: false;
  hostIPC: false;
  terminationGracePeriodSeconds: number;
  nodeSelector: Labels;
  securityContext: PodSecurityContext;
  containers: PlatformContainer[];
  volumes: Volume[];
}

export interface Deployment {
  apiVersion: "apps/v1";
  kind: "Deployment";
  metadata: { name: string; namespace: string; labels: Labels };
  spec: {
    replicas: number;
    selector: LabelSelector;
    template: { metadata: { labels: Labels }; spec: PlatformPodSpec };
  };
}

export type PlatformObject =
  Namespace | ServiceAccount | NetworkPolicy | Service | Deployment;

/** Supabase's session pooler (see PlatformSettings.databasePort). */
export const DEFAULT_DATABASE_PORT = 5432;

/** Cloudflare's tunnel edge port, for the cloudflared connector only (D-195). */
export const TUNNEL_EDGE_PORT = 7844;

export function databasePortOf(settings: PlatformSettings): number {
  return settings.databasePort ?? DEFAULT_DATABASE_PORT;
}

const HOST_NAME = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const DIGEST_PINNED = /@sha256:[0-9a-f]{64}$/;
const IPV4 =
  /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])$/;

export function checkPlatformSettings(settings: PlatformSettings): void {
  for (const [name, image] of Object.entries(settings.images)) {
    if (!DIGEST_PINNED.test(image))
      throw new Error(`${name} image must be pinned by digest`);
  }
  if (!Number.isInteger(settings.serviceUser) || settings.serviceUser < 1) {
    throw new Error("serviceUser must be a non-root user id");
  }
  const port = databasePortOf(settings);
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    port === 443 ||
    port === 53
  ) {
    throw new Error("databasePort must be the database's own port");
  }
  for (const [name, value] of Object.entries(settings.receiver)) {
    if (value.trim() === "") throw new Error(`receiver ${name} is empty`);
  }
  try {
    parseWindmillHost(settings.windmill.host);
  } catch (error) {
    throw new Error(`windmill host ${(error as Error).message}`);
  }
  try {
    parseWindmillWorkspace(settings.windmill.workspace);
  } catch (error) {
    throw new Error(`windmill workspace ${(error as Error).message}`);
  }
  if (!HOST_NAME.test(settings.app.host))
    throw new Error("app host must be a plain lowercase host name");
  const { androidCertificate } = settings.app;
  if (androidCertificate !== undefined && !CERTIFICATE_SHA256.test(androidCertificate))
    throw new Error("app androidCertificate must be a SHA-256 fingerprint");
  // Read from a JSON file at render time, so a missing entry is named here, not met as a crash.
  const api = settings.kubernetesApi as
    Partial<PlatformSettings["kubernetesApi"]> | undefined;
  if (
    !Array.isArray(api?.addresses) ||
    api.addresses.length === 0 ||
    api.addresses.some((address) => !IPV4.test(address) || address === "0.0.0.0") ||
    new Set(api.addresses).size !== api.addresses.length
  ) {
    throw new Error("kubernetesApi addresses must be one or more plain IPv4 addresses");
  }
  const apiPort = api.port;
  if (
    apiPort === undefined ||
    !Number.isInteger(apiPort) ||
    apiPort < 1 ||
    apiPort > 65535 ||
    apiPort === 53
  ) {
    throw new Error("kubernetesApi port must be the API server's own port");
  }
}

const labels = (): Labels => ({ [LABEL_MANAGED_BY]: MANAGED_BY_INFRA });

/** Every agent namespace (slice 3 labels them), and its egress proxy pods only. */
const AGENT_PROXY_PODS: NetworkPolicyPeer = {
  namespaceSelector: {
    matchLabels: { [LABEL_MANAGED_BY]: MANAGED_BY_INFRA },
    matchExpressions: [{ key: LABEL_PROJECT, operator: "Exists" }],
  },
  podSelector: { matchLabels: { [LABEL_COMPONENT]: "proxy" } },
};

const PUBLIC_IPV4: NetworkPolicyPeer = {
  ipBlock: { cidr: "0.0.0.0/0", except: [...NON_PUBLIC_IPV4] },
};

const samePods = (podLabels: Labels): NetworkPolicyPeer => ({
  podSelector: { matchLabels: { ...podLabels } },
});

/**
 * Everything in the platform namespace, in apply order. `projects` are the slugs whose agent
 * namespaces the run watcher watches: the same list `render.ts` makes those namespaces from.
 */
export function platformObjects(
  settings: PlatformSettings,
  projects: readonly string[],
): PlatformObject[] {
  checkPlatformSettings(settings);
  const agentNamespaces = projects.map((slug) => agentNamespace(slug));
  const dns: NetworkPolicy["spec"]["egress"][number] = {
    to: [
      {
        namespaceSelector: {
          matchLabels: { "kubernetes.io/metadata.name": settings.clusterDns.namespace },
        },
        podSelector: { matchLabels: { ...settings.clusterDns.podLabels } },
      },
    ],
    ports: [
      { protocol: "UDP", port: 53 },
      { protocol: "TCP", port: 53 },
    ],
  };
  const database: NetworkPolicy["spec"]["egress"][number] = {
    to: [PUBLIC_IPV4],
    ports: [{ protocol: "TCP", port: databasePortOf(settings) }],
  };
  // 443 on public addresses, for the proxies and the tunnel connector only.
  const publicHttps: NetworkPolicy["spec"]["egress"][number] = {
    to: [PUBLIC_IPV4],
    ports: [{ protocol: "TCP", port: 443 }],
  };
  // The state API and the receiver reach Windmill only through the shared proxy (D-284, D-328).
  const windmillProxy: NetworkPolicy["spec"]["egress"][number] = {
    to: [samePods(WINDMILL_PROXY.podLabels)],
    ports: [{ protocol: "TCP", port: WINDMILL_PROXY.port }],
  };
  // The run watcher reaches the API server at its own address and port only (D-330).
  const kubernetesApi: NetworkPolicy["spec"]["egress"][number] = {
    to: settings.kubernetesApi.addresses.map((address) => ({
      ipBlock: { cidr: `${address}/32`, except: [] },
    })),
    ports: [{ protocol: "TCP", port: settings.kubernetesApi.port }],
  };

  const namespace: Namespace = {
    apiVersion: "v1",
    kind: "Namespace",
    metadata: {
      name: PLATFORM_NAMESPACE,
      labels: {
        ...labels(),
        "pod-security.kubernetes.io/enforce": "restricted",
        "pod-security.kubernetes.io/audit": "restricted",
        "pod-security.kubernetes.io/warn": "restricted",
      },
    },
  };

  const policy = (
    name: string,
    podLabels: Labels | undefined,
    ingress: NetworkPolicy["spec"]["ingress"],
    egress: NetworkPolicy["spec"]["egress"],
  ): NetworkPolicy => ({
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: { name, namespace: PLATFORM_NAMESPACE, labels: labels() },
    spec: {
      podSelector: podLabels ? { matchLabels: { ...podLabels } } : {},
      policyTypes: ["Ingress", "Egress"],
      ingress,
      egress,
    },
  });

  const policies: NetworkPolicy[] = [
    policy("default-deny", undefined, [], []),
    // The state API: only the agents' egress proxies call its port (D-195); the runner does not.
    // The tunnel connector reaches its public port only, which serves the planning chat's routes
    // under `/api` (D-271, D-282, D-343).
    policy(
      STATE_API.name,
      STATE_API.podLabels,
      [
        {
          from: [AGENT_PROXY_PODS],
          ports: [{ protocol: "TCP", port: STATE_API.port }],
        },
        {
          from: [samePods(CLOUDFLARED.podLabels)],
          ports: [{ protocol: "TCP", port: STATE_API_PUBLIC.port }],
        },
      ],
      [dns, database, windmillProxy],
    ),
    // The receiver: only the tunnel connector delivers webhooks to it.
    policy(
      RECEIVER.name,
      RECEIVER.podLabels,
      [
        {
          from: [samePods(CLOUDFLARED.podLabels)],
          ports: [{ protocol: "TCP", port: RECEIVER.port }],
        },
      ],
      [dns, database, windmillProxy],
    ),
    // The Windmill proxy: only the state API, the receiver, the run watcher and the app's service call it; it
    // reaches DNS and 443 on public addresses, and its allow-list holds the calls to Windmill's
    // host (D-284, D-328, D-330).
    policy(
      WINDMILL_PROXY.name,
      WINDMILL_PROXY.podLabels,
      [
        {
          from: [
            samePods(STATE_API.podLabels),
            samePods(RECEIVER.podLabels),
            samePods(RUN_WATCHER.podLabels),
            samePods(APP_SERVER.podLabels),
          ],
          ports: [{ protocol: "TCP", port: WINDMILL_PROXY.port }],
        },
      ],
      [dns, publicHttps],
    ),
    // The app's service: only the tunnel connector brings it requests. Its calls to Google and
    // to the chat's model go through a proxy each (ADR 0126, ADR 0128).
    policy(
      APP_SERVER.name,
      APP_SERVER.podLabels,
      [
        {
          from: [samePods(CLOUDFLARED.podLabels)],
          ports: [{ protocol: "TCP", port: APP_SERVER.port }],
        },
      ],
      [
        dns,
        database,
        windmillProxy,
        {
          to: [samePods(GOOGLE_PROXY.podLabels)],
          ports: [{ protocol: "TCP", port: GOOGLE_PROXY.port }],
        },
        {
          to: [samePods(CHAT_PROXY.podLabels)],
          ports: [{ protocol: "TCP", port: CHAT_PROXY.port }],
        },
      ],
    ),
    policy(
      CHAT_PROXY.name,
      CHAT_PROXY.podLabels,
      [
        {
          from: [samePods(APP_SERVER.podLabels)],
          ports: [{ protocol: "TCP", port: CHAT_PROXY.port }],
        },
      ],
      [dns, publicHttps],
    ),
    policy(
      GOOGLE_PROXY.name,
      GOOGLE_PROXY.podLabels,
      [
        {
          from: [samePods(APP_SERVER.podLabels)],
          ports: [{ protocol: "TCP", port: GOOGLE_PROXY.port }],
        },
      ],
      [dns, publicHttps],
    ),
    // The run watcher: nothing calls it (the kubelet's probes come from the node, as for the
    // connector); it reaches DNS, the API server and the Windmill proxy, and nothing else (D-330).
    policy(
      RUN_WATCHER.name,
      RUN_WATCHER.podLabels,
      [],
      [dns, kubernetesApi, windmillProxy],
    ),
    // The connector: no ingress; egress to DNS, the receiver, the state API's public port, the app's
    // service, Foreman's own Windmill, Cloudflare's API on 443 and Cloudflare's tunnel edge on 7844 (TCP and UDP). Only this pod
    // gets 7844.
    policy(
      CLOUDFLARED.name,
      CLOUDFLARED.podLabels,
      [],
      [
        dns,
        {
          to: [samePods(RECEIVER.podLabels)],
          ports: [{ protocol: "TCP", port: RECEIVER.port }],
        },
        {
          to: [samePods(STATE_API_PUBLIC.podLabels)],
          ports: [{ protocol: "TCP", port: STATE_API_PUBLIC.port }],
        },
        {
          to: [samePods(APP_SERVER.podLabels)],
          ports: [{ protocol: "TCP", port: APP_SERVER.port }],
        },
        // Foreman's own Windmill, in its own namespace (ADR 0136).
        {
          to: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": WINDMILL_NAMESPACE },
              },
              podSelector: { matchLabels: { ...WINDMILL.podLabels } },
            },
          ],
          ports: [{ protocol: "TCP", port: WINDMILL.port }],
        },
        publicHttps,
        {
          to: [PUBLIC_IPV4],
          ports: [
            { protocol: "TCP", port: TUNNEL_EDGE_PORT },
            { protocol: "UDP", port: TUNNEL_EDGE_PORT },
          ],
        },
      ],
    ),
  ];

  const services = [
    STATE_API,
    STATE_API_PUBLIC,
    RECEIVER,
    WINDMILL_PROXY,
    APP_SERVER,
    GOOGLE_PROXY,
    CHAT_PROXY,
  ].map((svc): Service => ({
    apiVersion: "v1",
    kind: "Service",
    metadata: { name: svc.name, namespace: PLATFORM_NAMESPACE, labels: labels() },
    spec: {
      type: "ClusterIP",
      selector: { ...svc.podLabels },
      ports: [{ name: "http", protocol: "TCP", port: svc.port, targetPort: svc.port }],
    },
  }));

  const health = (port: number, path: string): ContainerProbe => ({
    httpGet: { path, port },
    periodSeconds: 10,
  });
  const secretEnv = (name: string, ref: { name: string; key: string }): EnvVar => ({
    name,
    valueFrom: { secretKeyRef: { name: ref.name, key: ref.key } },
  });
  // Where both services start their flows, through the shared proxy. Plain values, not secrets.
  const windmillEnv: EnvVar[] = [
    { name: WINDMILL_ENV.host, value: settings.windmill.host },
    { name: WINDMILL_ENV.workspace, value: settings.windmill.workspace },
    { name: WINDMILL_ENV.proxy, value: serviceUrl(WINDMILL_PROXY) },
  ];

  const stateApi = deployment(
    STATE_API.name,
    STATE_API.podLabels,
    settings.serviceUser,
    {
      name: STATE_API.name,
      image: settings.images.stateApi,
      env: [
        { name: "PORT", value: String(STATE_API.port) },
        secretEnv("DATABASE_URL", PLATFORM_SECRETS.stateApiDatabase),
        { name: "PUBLIC_PORT", value: String(STATE_API_PUBLIC.port) },
        {
          name: secretEnvName(PLANNING_TOKEN_SHA256_PATH),
          valueFrom: {
            secretKeyRef: { ...PLATFORM_SECRETS.stateApiPlanningToken, optional: true },
          },
        },
        {
          name: secretEnvName(WINDMILL_PLAN_APPROVAL_TOKEN_PATH),
          valueFrom: {
            secretKeyRef: { ...PLATFORM_SECRETS.stateApiWindmillToken, optional: true },
          },
        },
        ...windmillEnv,
      ],
      port: STATE_API.port,
      publicPort: STATE_API_PUBLIC.port,
      probe: health(STATE_API.port, "/health"),
      resources: settings.resources.stateApi,
    },
  );
  const receiver = deployment(RECEIVER.name, RECEIVER.podLabels, settings.serviceUser, {
    name: RECEIVER.name,
    image: settings.images.receiver,
    env: [
      { name: "PORT", value: String(RECEIVER.port) },
      secretEnv("DATABASE_URL", PLATFORM_SECRETS.receiverDatabase),
      secretEnv(
        secretEnvName(RECEIVER_WEBHOOK_SECRET_PATH),
        PLATFORM_SECRETS.receiverWebhookSecret,
      ),
      {
        name: "GITHUB_DEVELOPER_APP_LOGIN",
        value: settings.receiver.developerAppLogin,
      },
      { name: "GITHUB_DESIGNER_APP_LOGIN", value: settings.receiver.designerAppLogin },
      { name: "GITHUB_RUNNER_APP_SLUG", value: settings.receiver.runnerAppSlug },
      {
        name: secretEnvName(RECEIVER_WINDMILL_TOKEN_PATH),
        valueFrom: {
          secretKeyRef: { ...PLATFORM_SECRETS.receiverWindmillToken, optional: true },
        },
      },
      ...windmillEnv,
    ],
    port: RECEIVER.port,
    probe: health(RECEIVER.port, "/health"),
    resources: settings.resources.receiver,
  });
  const connector = deployment(
    CLOUDFLARED.name,
    CLOUDFLARED.podLabels,
    CLOUDFLARED.user,
    {
      name: CLOUDFLARED.name,
      image: CLOUDFLARED.image,
      // The image's entrypoint is `cloudflared --no-autoupdate`. The routing lives in Cloudflare
      // (remotely managed tunnel), so the connector needs only its token, read from TUNNEL_TOKEN.
      args: ["tunnel", "--metrics", `0.0.0.0:${CLOUDFLARED.metricsPort}`, "run"],
      env: [secretEnv("TUNNEL_TOKEN", PLATFORM_SECRETS.tunnelToken)],
      port: CLOUDFLARED.metricsPort,
      probe: health(CLOUDFLARED.metricsPort, "/ready"),
      resources: settings.resources.cloudflared,
    },
  );

  // The agents' egress proxy, configured from the environment with a fixed list of hosts: no state
  // API route, and a model provider with its Secret only for the chat (D-284, D-328, ADR 0128). The proxy also reads a run id, which
  // is only its log label, and two model request ceilings, which have no meaning without a provider (O-101).
  const proxy = (
    { name, podLabels, port }: { name: string; podLabels: Labels; port: number },
    hosts: readonly string[],
    resources: Resources,
    model: { providers: object[]; requests: number; env: EnvVar[] } = {
      providers: [],
      requests: 1,
      env: [],
    },
  ): Deployment =>
    deployment(name, podLabels, settings.serviceUser, {
      name,
      image: settings.images.egressProxy,
      env: [
        { name: "PORT", value: String(port) },
        { name: "RUN_ID", value: name },
        { name: "ALLOWED_HOSTS", value: hosts.join(",") },
        { name: "MODEL_PROVIDERS", value: JSON.stringify(model.providers) },
        { name: "MAX_MODEL_REQUESTS", value: String(model.requests) },
        { name: "MAX_REJECTED_MODEL_REQUESTS", value: String(model.requests) },
        { name: "STATE_API_UPSTREAM", value: "" },
        ...model.env,
      ],
      port,
      probe: health(port, "/health"),
      resources,
    });
  const windmill = proxy(
    WINDMILL_PROXY,
    [settings.windmill.host],
    settings.resources.windmillProxy,
  );
  const google = proxy(
    GOOGLE_PROXY,
    GOOGLE_PROXY.hosts,
    settings.resources.googleProxy,
  );
  // It tunnels nowhere: the one way out is the provider's own route.
  const chat = proxy(CHAT_PROXY, [], settings.resources.chatProxy, {
    providers: [CHAT_PROXY.provider],
    requests: CHAT_MODEL_REQUESTS,
    env: [
      secretEnv(
        secretEnvName(CHAT_PROXY.provider.secretPath),
        PLATFORM_SECRETS.chatModelKey,
      ),
    ],
  });

  const appServer = deployment(
    APP_SERVER.name,
    APP_SERVER.podLabels,
    settings.serviceUser,
    {
      name: APP_SERVER.name,
      image: settings.images.appServer,
      env: [
        { name: "PORT", value: String(APP_SERVER.port) },
        secretEnv("DATABASE_URL", PLATFORM_SECRETS.appServerDatabase),
        { name: APP_ORIGIN_ENV, value: `https://${settings.app.host}` },
        { name: ANDROID_CERTIFICATE_ENV, value: settings.app.androidCertificate ?? "" },
        // To start a build, and to link to the Answer a request form.
        { name: WINDMILL_ENV.host, value: settings.windmill.host },
        { name: WINDMILL_ENV.workspace, value: settings.windmill.workspace },
        { name: WINDMILL_PROXY_ENV, value: serviceUrl(WINDMILL_PROXY) },
        {
          name: secretEnvName(APP_WINDMILL_TOKEN_PATH),
          valueFrom: {
            secretKeyRef: {
              ...PLATFORM_SECRETS.appServerWindmillToken,
              optional: true,
            },
          },
        },
        { name: "HTTPS_PROXY", value: serviceUrl(GOOGLE_PROXY) },
        { name: MODEL_PROXY_ENV, value: serviceUrl(CHAT_PROXY) },
        secretEnv(
          secretEnvName(GOOGLE_CLIENT_ID_PATH),
          PLATFORM_SECRETS.appServerGoogleClientId,
        ),
        secretEnv(
          secretEnvName(GOOGLE_CLIENT_SECRET_PATH),
          PLATFORM_SECRETS.appServerGoogleClientSecret,
        ),
        {
          name: secretEnvName(GOOGLE_ACCOUNT_ID_PATH),
          valueFrom: {
            secretKeyRef: {
              ...PLATFORM_SECRETS.appServerGoogleAccountId,
              optional: true,
            },
          },
        },
      ],
      port: APP_SERVER.port,
      probe: health(APP_SERVER.port, "/health"),
      resources: settings.resources.appServer,
    },
  );

  // The run watcher's own identity (D-330). The account mounts no token by itself: only the
  // watcher's pod asks for one, so no other pod that names it by mistake gets a token.
  const watcherAccount: ServiceAccount = {
    apiVersion: "v1",
    kind: "ServiceAccount",
    metadata: {
      name: RUN_WATCHER.serviceAccount,
      namespace: PLATFORM_NAMESPACE,
      labels: labels(),
    },
    automountServiceAccountToken: false,
  };
  const watcher = deployment(
    RUN_WATCHER.name,
    RUN_WATCHER.podLabels,
    settings.serviceUser,
    {
      name: RUN_WATCHER.name,
      image: settings.images.runWatcher,
      env: [
        { name: "PORT", value: String(RUN_WATCHER.port) },
        { name: RUN_WATCHER_ENV.kubernetesApi, value: RUN_WATCHER.apiServer },
        { name: RUN_WATCHER_ENV.agentNamespaces, value: agentNamespaces.join(",") },
        {
          name: secretEnvName(RUN_WATCHER_WINDMILL_TOKEN_PATH),
          valueFrom: {
            secretKeyRef: {
              ...PLATFORM_SECRETS.runWatcherWindmillToken,
              optional: true,
            },
          },
        },
        ...windmillEnv,
      ],
      port: RUN_WATCHER.port,
      probe: health(RUN_WATCHER.port, "/health"),
      resources: settings.resources.runWatcher,
      serviceAccount: RUN_WATCHER.serviceAccount,
    },
  );

  return [
    namespace,
    watcherAccount,
    ...policies,
    ...services,
    stateApi,
    receiver,
    connector,
    windmill,
    watcher,
    appServer,
    google,
    chat,
  ];
}

interface DeploymentParts {
  name: string;
  image: string;
  args?: string[];
  env: EnvVar[];
  port: number;
  /** A second, public port (the state API's, D-271). */
  publicPort?: number;
  probe: ContainerProbe;
  resources: Resources;
  /**
   * The ServiceAccount whose token the pod mounts. Only the run watcher has one (D-330); every
   * other pod mounts no token.
   */
  serviceAccount?: string;
}

/** One replica on the platform pool, hardened as ADR 0106 section 4 asks of every pod. */
function deployment(
  name: string,
  podLabels: Labels,
  user: number,
  parts: DeploymentParts,
): Deployment {
  const template = { ...podLabels, ...labels() };
  return {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name, namespace: PLATFORM_NAMESPACE, labels: labels() },
    spec: {
      replicas: 1,
      selector: { matchLabels: { ...podLabels } },
      template: {
        metadata: { labels: template },
        spec: {
          ...(parts.serviceAccount === undefined
            ? { automountServiceAccountToken: false }
            : {
                serviceAccountName: parts.serviceAccount,
                automountServiceAccountToken: true,
              }),
          enableServiceLinks: false,
          hostNetwork: false,
          hostPID: false,
          hostIPC: false,
          terminationGracePeriodSeconds: 30,
          nodeSelector: { [PLATFORM_POOL.key]: PLATFORM_POOL.value },
          securityContext: {
            runAsNonRoot: true,
            runAsUser: user,
            runAsGroup: user,
            fsGroup: user,
            seccompProfile: { type: "RuntimeDefault" },
          },
          containers: [
            {
              name: parts.name,
              image: parts.image,
              imagePullPolicy: "IfNotPresent",
              ...(parts.args ? { args: parts.args } : {}),
              env: parts.env,
              ports: [
                { name: "http", containerPort: parts.port, protocol: "TCP" },
                ...(parts.publicPort === undefined
                  ? []
                  : [
                      {
                        name: "public",
                        containerPort: parts.publicPort,
                        protocol: "TCP" as const,
                      },
                    ]),
              ],
              readinessProbe: parts.probe,
              livenessProbe: { ...parts.probe, periodSeconds: 30 },
              resources: parts.resources,
              securityContext: {
                runAsNonRoot: true,
                runAsUser: user,
                runAsGroup: user,
                readOnlyRootFilesystem: true,
                allowPrivilegeEscalation: false,
                privileged: false,
                capabilities: { drop: ["ALL"] },
                seccompProfile: { type: "RuntimeDefault" },
              },
              volumeMounts: [{ name: "tmp", mountPath: "/tmp", readOnly: false }],
            },
          ],
          volumes: [{ name: "tmp", emptyDir: { sizeLimit: "64Mi" } }],
        },
      },
    },
  };
}

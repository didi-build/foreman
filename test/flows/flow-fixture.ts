// Test support for the flows (build plan M3.1, M3.2): the reconcile fixture's store, contracts,
// guards, clock, ids and fake GitHub, plus a fake agent runtime, a fake task source, a fake read
// of CI's `qa-site` builds, generated state API tokens and a Windmill execution count the test
// sets, the discussion record a Council run's image gives for the discussion its task carried
// (ADR 0119 slice 6e), and recording stand-ins for QA's posts and the screen lock's images (D-513,
// D-557). Fake data only; nothing reaches Windmill, a cluster, a model or GitHub.
import { healthyRepositories } from "../../src/adapters/github/repository-health-fake.ts";
import { randomBytes } from "node:crypto";
import { FakeQaReports } from "../../src/adapters/github/qa-reports-fake.ts";
import { FakeScreenLockImages } from "../../src/adapters/github/screen-lock-images-fake.ts";

import type {
  AgentRunStatus,
  RunLimits,
} from "../../src/adapters/agent-runtime/runtime.ts";
import {
  windmillGitHubAppTokens,
  type FlowDeps,
  type FlowRuntime,
  type RunToStart,
} from "../../flows/lib/compose.ts";
import {
  createFakeStagingBuilds,
  createFakeClusterTarget,
  createFakeStagingTarget,
  type FakeStagingBuilds,
  type FakeClusterTarget,
  type FakeStagingTarget,
} from "../../src/adapters/deploy/fake.ts";
import { createFakePublicNames } from "../../src/adapters/dns/fake.ts";
import { createFakeShortLivedVariables } from "../../src/adapters/windmill/fake-short-lived-variables.ts";
import { createFakeBootstrap } from "../../src/adapters/github/bootstrap-fake.ts";
import {
  createFakeProjectRepositories,
  createFakeProjectSettings,
  createFakeProjectWorkflows,
} from "../../src/adapters/github/new-project-fake.ts";
import {
  createFakeRepoMaps,
  createFakeRepoScans,
} from "../../src/adapters/repo-map/fake.ts";
import { createFakeScreenshotBundles } from "../../src/adapters/screenshots/fake.ts";
import type {
  AddOnlyApplies,
  AddOnlyApplyJob,
} from "../../src/core/add-only-applies.ts";
import type {
  ClusterReleases,
  ImagesBuild,
  PlatformApplied,
  ServicesDown,
} from "../../src/core/cluster-release.ts";
import type { Alert } from "../../src/core/alerts.ts";
import type { DiscussionRecord } from "../../src/core/discussion-record.ts";
import type { QaSiteRead, QaSites } from "../../src/core/qa-site.ts";
import type { AppAnswer } from "../../src/core/app-answers.ts";
import { isMade } from "../../src/core/project-proposals.ts";
import type { TappedProject } from "../../src/core/project-taps.ts";
import type { Hosting } from "../../src/core/hosting.ts";
import type { ModelBill } from "../../src/core/model-bills.ts";
import type { ChatRecord } from "../../src/core/app-chats.ts";
import { SUBMITTABLE_STATES } from "../../src/core/plans.ts";
import type { ReconcileDeps } from "../../src/core/reconcile.ts";
import type { StagingChecker } from "../../src/core/staging.ts";
import { createReconcileFixture, HEAD } from "../reconcile-fixture.ts";
import { createFakeStagingChecker } from "../staging-fixture.ts";
import { createFakeModelEval } from "./model-eval-fake.ts";

/** The Answer a request form's page the fake alerts link to (ADR 0124). */
export const ALERT_CLICK =
  "https://windmill.example/flows/get/f/foreman/answer_request?workspace=foreman";

export { HEAD };

export interface FakeRuntime extends FlowRuntime {
  started: { task: unknown; limits: RunLimits }[];
  polled: unknown[];
  cancelled: unknown[];
  cleaned: unknown[];
  /** What `poll` reports for a run id; running when unset. */
  status: Map<string, AgentRunStatus>;
  /** Makes the next `start` or `cancel` fail. */
  failNext: Set<"start" | "cancel">;
  /** Runs before `start` returns, to change the store while a run is starting. */
  duringStart?: () => Promise<void>;
}

function createFakeRuntime(): FakeRuntime {
  const fail = (step: "start" | "cancel") => {
    if (!runtime.failNext.delete(step)) return;
    throw new Error(`the fake runtime refused to ${step}`);
  };
  const runtime: FakeRuntime = {
    started: [],
    polled: [],
    cancelled: [],
    cleaned: [],
    status: new Map(),
    failNext: new Set(),
    async start(task, limits) {
      fail("start");
      runtime.started.push({ task, limits });
      await runtime.duringStart?.();
      return { runtime: "fake", runId: (task as { runId: string }).runId };
    },
    async poll(handle) {
      runtime.polled.push(handle);
      return (
        runtime.status.get((handle as { runId: string }).runId) ?? { state: "running" }
      );
    },
    async cancel(handle) {
      fail("cancel");
      runtime.cancelled.push(handle);
    },
    async cleanup(handle) {
      runtime.cleaned.push(handle);
    },
  };
  return runtime;
}

export type FlowFixture = Awaited<ReturnType<typeof createFlowFixture>>;

/**
 * What a Council run's image reports for the discussion its task carried (ADR 0119 slice 6e):
 * each persona of the cast gives one view, in order, and nobody is pulled in. As a result's
 * `discussion`, to spread into it; nothing for a run whose task carried none, such as any run
 * that is not the Council's.
 */
export function discussionAsSent(
  f: Pick<FlowFixture, "tasksFor">,
  runId: string,
): { discussion?: DiscussionRecord } {
  const sent = f.tasksFor.find((start) => start.run.id === runId)?.discussion;
  if (!sent) return {};
  return {
    discussion: {
      chair: sent.chair,
      cast: [...sent.cast],
      views: sent.cast.map((persona) => ({ persona, text: `The ${persona}'s view.` })),
      pullIns: [],
      refusedPullIns: [],
    },
  };
}

/** The add-only apply jobs the daily check reads from GitHub (O-158), as the test sets them. */
export interface FakeAddOnlyApplies extends AddOnlyApplies {
  jobs: AddOnlyApplyJob[];
  /** Makes the read throw, as a refused token or a failed call would. */
  fail: boolean;
  /** The window start each read was asked for. */
  reads: Date[];
}

function createFakeAddOnlyApplies(): FakeAddOnlyApplies {
  const fake: FakeAddOnlyApplies = {
    jobs: [],
    fail: false,
    reads: [],
    async jobsSince(since) {
      fake.reads.push(since);
      if (fake.fail) throw new Error("the fake GitHub refused the read");
      return fake.jobs;
    },
  };
  return fake;
}

/** CI's `qa-site` builds for QA's browser (ADR 0119 slice 5c), as the test sets them. */
export interface FakeQaSites extends QaSites {
  /** What a read gives, by `repo#workflowRunId`; none kept when unset. */
  sites: Map<string, QaSiteRead>;
  /** Each read, as `repo#workflowRunId`. */
  reads: string[];
}

function createFakeQaSites(): FakeQaSites {
  const fake: FakeQaSites = {
    sites: new Map(),
    reads: [],
    async read(repo, workflowRunId) {
      const key = `${repo}#${workflowRunId}`;
      fake.reads.push(key);
      return fake.sites.get(key) ?? { found: false, reason: "missing" };
    },
  };
  return fake;
}

/** Foreman's newest build and apply the daily check reads from GitHub (O-166), as the test sets them. */
export interface FakeClusterReleases extends ClusterReleases {
  build: ImagesBuild | null;
  applied: PlatformApplied | null;
  down: ServicesDown | null;
  /** Makes each read throw, as a refused token or a failed call would. */
  fail: boolean;
  /** The repositories each read was asked for. */
  reads: string[];
}

function createFakeClusterReleases(): FakeClusterReleases {
  const fake: FakeClusterReleases = {
    build: null,
    applied: null,
    down: null,
    fail: false,
    reads: [],
    async latestBuild(repo) {
      fake.reads.push(repo);
      if (fake.fail) throw new Error("the fake GitHub refused the read");
      return fake.build;
    },
    async latestApplied(repo) {
      fake.reads.push(repo);
      if (fake.fail) throw new Error("the fake GitHub refused the read");
      return fake.applied;
    },
    async servicesDown(repo) {
      fake.reads.push(repo);
      if (fake.fail) throw new Error("the fake GitHub refused the read");
      return fake.down;
    },
  };
  return fake;
}

/**
 * The composition's real GitHub App token ports (O-125) with no App key stored: each App's first
 * token fails on reading its key, so nothing is signed or sent. Its HTTP ports refuse and record,
 * so a test can check that nothing was sent.
 */
export function appTokensWithoutKeys() {
  const sent: string[] = [];
  const tokens = windmillGitHubAppTokens(
    {
      secret: async (path) => {
        throw new Error(`${path} is not stored`);
      },
      value: async () => "1001",
    },
    { now: () => new Date(0) },
    {
      get: {
        get: async (request) => {
          sent.push(request.path);
          throw new Error("no network in tests");
        },
      },
      post: {
        post: async (request) => {
          sent.push(request.path);
          throw new Error("no network in tests");
        },
      },
    },
  );
  return { ...tokens, sent };
}

/**
 * The flow parts around a fixture's core deps: a fake runtime, a fake task source that keeps
 * what each start was given, generated tokens and a Windmill execution count the test sets.
 */
export function flowDepsFor(
  base: ReconcileDeps,
  stagingChecker: StagingChecker = createFakeStagingChecker(),
  staging: {
    builds?: FakeStagingBuilds;
    target?: FakeStagingTarget;
    cluster?: FakeClusterTarget;
  } = {},
) {
  const runtime = createFakeRuntime();
  const stagingBuilds = staging.builds ?? createFakeStagingBuilds();
  const stagingTarget = staging.target ?? createFakeStagingTarget();
  const clusterTarget = staging.cluster ?? createFakeClusterTarget();
  const clusterReleases = createFakeClusterReleases();
  const shortLivedVariables = createFakeShortLivedVariables();
  const screenshots = createFakeScreenshotBundles();
  const repoMaps = createFakeRepoMaps();
  const qaSites = createFakeQaSites();
  const qaReports = new FakeQaReports();
  const screenLockImages = new FakeScreenLockImages();
  const repoScans = createFakeRepoScans();
  const projectSettings = createFakeProjectSettings();
  const projectWorkflows = createFakeProjectWorkflows();
  const publicNames = createFakePublicNames();
  // Didi's push alerts (ADR 0124): every alert sent, in order; `failAlerts` makes the next send throw.
  const sentAlerts: Alert[] = [];
  const alertControl = { fail: false };
  const alerts = {
    notifier: {
      send: async (alert: Alert) => {
        if (alertControl.fail) throw new Error("ntfy answered 503");
        sentAlerts.push(alert);
      },
    },
    answerFormUrl: ALERT_CLICK,
  };
  const projectRepositories = createFakeProjectRepositories();
  // One fake for both ports, so a grant, a restart and a removal see the same state (O-114).
  const bootstrap = createFakeBootstrap();
  const addOnlyApplies = createFakeAddOnlyApplies();
  const modelEval = createFakeModelEval();
  /** DeepInfra's bill: the same use every day, until a test makes it fail. */
  const billControl = { fail: false };
  /** DigitalOcean: one month's bill and one server, until a test makes it fail. */
  const hostingControl = { fail: false };
  const hosting: Hosting = {
    async bills() {
      if (hostingControl.fail) throw new Error("DigitalOcean answered 503");
      return [
        {
          month: "2026-12",
          usd: 42.5,
          taxUsd: 4.89,
          billedThrough: new Date("2026-12-22T06:00:00Z"),
        },
      ];
    },
    async servers() {
      return [{ id: "1", name: "platform-abc", since: new Date(0) }];
    },
    async samples(id, from) {
      if (id !== "1") return [];
      const sample = (minutes: number) => ({
        at: new Date(from.getTime() + minutes * 60_000),
        memoryUsedGb: 1.5,
        cpuSeconds: minutes * 120,
        idleSeconds: minutes * 90,
      });
      return [sample(0), sample(10)];
    },
  };
  const modelBill: ModelBill = {
    async read() {
      if (billControl.fail) throw new Error("DeepInfra answered 503");
      return [
        {
          model: "maker/one",
          usd: 0.5,
          requests: 7,
          inputTokens: 100,
          cachedTokens: 60,
          outputTokens: 9,
        },
      ];
    },
  };
  /** The app's threads whose plan Didi tapped "Build it" on (ADR 0129). */
  const threads: ChatRecord[] = [];
  /** Didi's answers from the app (ADR 0131). */
  const appAnswers: AppAnswer[] = [];
  /** Didi's taps on "Create project" (ADR 0139). */
  const tappedProjects: TappedProject[] = [];
  /** The summaries of code kept for the app's chat, by project (D-602). */
  const summaries = new Map<string, { commitSha: string; text: string; at: Date }>();
  const tasksFor: RunToStart[] = [];
  const tokens: string[] = [];
  let executions: number | null = 120;
  const deps: FlowDeps = {
    ...base,
    runtime,
    stagingChecker,
    stagingBuilds,
    deployTargets: { cloudflare: stagingTarget, cluster: clusterTarget },
    clusterReleases,
    shortLivedVariables,
    screenshots,
    repoMaps,
    qaSites,
    qaReports,
    screenLockImages,
    repoScans,
    projectSettings,
    projectWorkflows,
    publicNames,
    alerts,
    projectRepositories,
    bootstrapAccess: bootstrap,
    bootstrapRuns: bootstrap,
    addOnlyApplies,
    modelEval,
    modelBill,
    hosting,
    repositoryHealth: healthyRepositories(),
    projectSummaries: {
      async save(projectId, summary) {
        summaries.set(projectId, summary);
      },
    },
    appAnswers: {
      async waiting() {
        const gates = await Promise.all(
          appAnswers.map(({ requestId }) => base.store.getGateRequest(requestId)),
        );
        return appAnswers.filter((_, index) => gates[index]?.status === "open");
      },
    },
    projectTaps: {
      unfinished: async () =>
        structuredClone(tappedProjects.filter(({ tap }) => !isMade(tap))),
      async begin(tap, at, aloneMs) {
        const known = tappedProjects.find(
          (p) => p.tap.messageId === tap.messageId,
        )!.tap;
        const taken = known.events.some(
          (event) =>
            event.try === tap.tries &&
            (event.kind === "set_up" ||
              event.kind === "stopped" ||
              (event.kind === "started" &&
                at.getTime() - event.at.getTime() < aloneMs)),
        );
        if (!taken)
          known.events.push({ try: tap.tries, kind: "started", reason: null, at });
        return !taken;
      },
      async add(tap, { kind, reason = null }, at) {
        const known = tappedProjects.find(
          (p) => p.tap.messageId === tap.messageId,
        )!.tap;
        known.events.push({ try: tap.tries, kind, reason, at });
      },
    },
    threadBuilds: {
      async waiting() {
        const states = await Promise.all(
          threads.map(async ({ id }) => (await base.store.getNode(id))?.state),
        );
        return threads.filter((_, index) => {
          const state = states[index];
          return state === undefined || SUBMITTABLE_STATES.includes(state);
        });
      },
    },
    // The task is what the fake runtime gets: the run's id, model and provider, and its token.
    tasks: {
      async taskFor(start) {
        tasksFor.push(start);
        return {
          runId: start.run.id,
          model: start.run.model,
          provider: start.run.provider,
          stateApiToken: start.stateApiToken,
        };
      },
    },
    // Generated per test run, never logged and never in an assertion message.
    newRunToken: () => {
      const token = randomBytes(32).toString("base64url");
      tokens.push(token);
      return token;
    },
    async executionsThisMonth() {
      if (executions === null) throw new Error("no Windmill token");
      return executions;
    },
    async close() {},
  };
  return {
    deps,
    runtime,
    stagingBuilds,
    stagingTarget,
    clusterTarget,
    clusterReleases,
    shortLivedVariables,
    screenshots,
    repoMaps,
    qaSites,
    qaReports,
    screenLockImages,
    repoScans,
    projectSettings,
    projectWorkflows,
    publicNames,
    projectRepositories,
    bootstrap,
    addOnlyApplies,
    modelEval,
    billControl,
    hostingControl,
    sentAlerts,
    alertControl,
    threads,
    appAnswers,
    tappedProjects,
    summaries,
    tasksFor,
    tokens,
    setExecutions: (count: number | null) => {
      executions = count;
    },
  };
}

export async function createFlowFixture(
  options: Parameters<typeof createReconcileFixture>[0] = {},
) {
  const f = await createReconcileFixture(options);
  const stagingChecker = createFakeStagingChecker();
  const {
    deps,
    runtime,
    stagingBuilds,
    stagingTarget,
    clusterTarget,
    clusterReleases,
    shortLivedVariables,
    screenshots,
    repoMaps,
    qaSites,
    qaReports,
    screenLockImages,
    repoScans,
    projectSettings,
    projectWorkflows,
    publicNames,
    projectRepositories,
    bootstrap,
    addOnlyApplies,
    modelEval,
    billControl,
    hostingControl,
    sentAlerts,
    alertControl,
    threads,
    appAnswers,
    tappedProjects,
    summaries,
    tasksFor,
    tokens,
    setExecutions,
  } = flowDepsFor(f.deps, stagingChecker);

  /** What a flow could have written for these nodes, to compare before and after. */
  async function footprint(...nodeIds: string[]) {
    return JSON.stringify({
      nodes: await Promise.all(nodeIds.map((id) => f.store.getNode(id))),
      transitions: await f.transitions(...nodeIds),
      runs: await Promise.all(nodeIds.map((id) => f.store.listRuns({ nodeId: id }))),
      decisions: await Promise.all(
        nodeIds.map((id) => f.store.listDecisionsForNode(id)),
      ),
      // When Didi was alerted to a request is the alert's own mark, not the item's state (ADR 0124).
      gates: (await f.store.listOpenGateRequests(f.projectId)).map((g) => ({
        ...g,
        lastNotifiedAt: null,
      })),
    });
  }

  return {
    ...f,
    deps,
    runtime,
    stagingChecker,
    stagingBuilds,
    stagingTarget,
    clusterTarget,
    clusterReleases,
    shortLivedVariables,
    screenshots,
    repoMaps,
    qaSites,
    qaReports,
    screenLockImages,
    repoScans,
    projectSettings,
    projectWorkflows,
    publicNames,
    projectRepositories,
    bootstrap,
    addOnlyApplies,
    modelEval,
    billControl,
    hostingControl,
    sentAlerts,
    alertControl,
    threads,
    appAnswers,
    tappedProjects,
    summaries,
    tasksFor,
    tokens,
    setExecutions,
    footprint,
    live: () => f.setting("dry_run", false),
    killed: () => f.setting("kill_switch", true),
  };
}

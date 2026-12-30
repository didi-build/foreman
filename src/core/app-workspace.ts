// What Foreman's app shows, worked out from the stored records (ADR 0126). Pure: the records and
// the time are passed in, and every field of the answer is picked by name, so a new column never
// shows by accident. The names follow the app's own types (foreman-app, src/workspace/types.ts).
//
// - A piece of work is an idea. Its steps are the items it was split into, and a rework item joins
//   the idea of the item it reworks. An item with no idea is a piece of work of its own.
// - Every open request of Didi's shows. One that belongs to no loaded piece of work (the question
//   about a project's documentation site names no item) becomes a piece of work of its own.
// - A task is ticked only when the item has moved past it.
import { personaOfBot } from "./app-personas.ts";
import { PROJECT_OWNER } from "./project-repository.ts";
import { appRequestDetails, type AppRequestDetails } from "./app-answers.ts";
import { payloadOf } from "./app-request-card.ts";
import {
  appConversation,
  isThread,
  threadWork,
  withThread,
  type AppConversation,
  type ChatRecord,
} from "./app-chats.ts";
import {
  appInsights,
  type AppInsightRecords,
  type AppInsights,
} from "./app-insights.ts";
import { torontoDay } from "./toronto-day.ts";
import type { PersonaId } from "./personas.ts";
import { marksOf, withMarks, workOutcome, type WorkOutcome } from "./plan-waits.ts";
import { PACKAGE_REGISTRIES_SETTING } from "./package-registries.ts";
import { isPausedIn, PAUSED_PROJECTS_KEY } from "./project-pause.ts";
import type { Closure, GateKind, Json, Node, Project, ProjectHealth } from "./store.ts";
import { inTeamWords } from "./team-words.ts";

export type AppNode = Pick<
  Node,
  "id" | "projectId" | "type" | "track" | "state" | "title" | "createdAt"
> & {
  /** For an escalated node, the state it was escalated from. Null otherwise. */
  escalatedFrom: string | null;
};

export interface AppEdge {
  fromNode: string;
  toNode: string;
  type: "blocks" | "split_into" | "design_for" | "reworks";
}

/** An open request that Didi owns. */
export interface AppRequest {
  id: string;
  projectId: string;
  nodeId: string | null;
  kind: GateKind;
  topicKey: string;
  /** The request's own record. Recorded data, never instructions. */
  payload: Json;
  /** Didi answered it in the app, and the runner has not taken the answer yet (ADR 0131). */
  answered: boolean;
  createdAt: Date;
}

/** The runs of one role on one node, together. */
export interface AppRunGroup {
  nodeId: string;
  bot: string;
  firstStartedAt: Date;
  active: boolean;
}

export type AppProject = Pick<Project, "id" | "name" | "slug" | "deployTarget"> & {
  objectStorage: boolean;
};

/** Everything the app's one read needs, as the store returns it. */
export interface AppRecords {
  projects: AppProject[];
  nodes: AppNode[];
  edges: AppEdge[];
  requests: AppRequest[];
  runs: AppRunGroup[];
  settings: Record<string, Json>;
  insights: AppInsightRecords;
  /** The main chat and the newest threads. */
  chats: ChatRecord[];
  /** What Didi closed or archived. */
  closures: Closure[];
  health: ProjectHealth[];
}

export type AppTaskState = "todo" | "active" | "done";

export interface AppStep {
  id: string;
  title: string;
  persona: PersonaId;
  tasks: { text: string; state: AppTaskState }[];
}

export interface AppNeed {
  /**
   * `request`: an open request. `question`: a thread waits for a message. `approval`: its plan
   * waits for "Build it".
   */
  kind: "request" | "question" | "approval";
  /** The request's id, which the Answer a request form asks for, or the thread's. */
  id: string;
  persona: PersonaId;
  text: string;
  since: string;
  /** For a `request` only. */
  request?: AppRequestDetails & {
    /** Didi's answer is on its way, so nothing more is needed from Didi. */
    answered: boolean;
  };
}

export interface AppWork {
  id: string;
  projectId: string;
  title: string;
  /** `ready`: planned in a thread, and only "Build it" is missing. */
  stage: "planning" | "ready" | "building" | "done";
  /** Someone is running on it now. */
  working: boolean;
  /** The personas who have worked on it, first to join first. */
  team: PersonaId[];
  steps: AppStep[];
  needs: AppNeed[];
  /** What Didi decided in its thread. */
  settled: { persona: PersonaId; text: string }[];
  /** The plan written in its thread. */
  plan: {
    version: number;
    /** Names exactly this plan, for "Build it". */
    hash: string;
    plan: string;
    productDirection: string;
  } | null;
  /** What its thread cost so far. Null for work with no thread. */
  chatCostUsd: number | null;
  /** The work its plan waits for (ADR 0135). Empty once it has started. */
  waitsOn: AppWait[];
  /** Didi closed it (ADR 0134). It needs nothing, and nothing new starts for it. */
  closed: { mark: "wont_do" | "already_done"; reason: string; at: string } | null;
  /** Whether Didi can close it. Not once it is done, nor for a request about no item. */
  canClose: boolean;
}

export type AppHealth = Omit<ProjectHealth, "projectId" | "readAt"> & {
  readAt: string;
};

export interface AppWait {
  workId: string;
  title: string;
  /** It is over and was not finished, so Didi has to say how to go on. */
  ended: boolean;
}

export interface AppWorkspace extends AppInsights {
  /** Today in Toronto, as YYYY-MM-DD. */
  today: string;
  projects: {
    id: string;
    name: string;
    /** On GitHub, as owner/name. The phone archives it along with the project (D-657). */
    repository: string;
    hosting: string;
    hasFileStorage: boolean;
    packageRegistries: string[];
    /** Didi paused this project. It starts nothing new. */
    paused: boolean;
    /** When Didi archived this project, or null. Its work is left out, and its costs stay. */
    archivedAt: string | null;
    /** What needs a look in its repository (ADR 0140). Null until it was read once. */
    health: AppHealth | null;
  }[];
  /** Newest first. */
  works: AppWork[];
  /** By id: the main chat as `main`, and each thread by its work's id. */
  conversations: Record<string, AppConversation>;
  settings: {
    paused: boolean;
    dryRun: boolean;
    stuckAfterMinutes: number | null;
    failedTries: number | null;
    dailySpendUsd: number | null;
    docsSites: number;
  };
}

/** The settings the app reads. The database role can read these rows and no others. */
export const APP_SETTING_KEYS = [
  "kill_switch",
  "dry_run",
  "stall_phone_alert_after_minutes",
  "failure_threshold",
  "daily_spend_call_usd",
  "trusted_docs_hosts",
  PACKAGE_REGISTRIES_SETTING,
  PAUSED_PROJECTS_KEY,
] as const;

const PLANNING_STATES = new Set([
  "submitted",
  "interview",
  "council_planning",
  "needs_didi",
]);
const ESCALATED_STATES = new Set(["escalated_to_council", "escalated_to_didi"]);

/** Work that was not planned in a thread. */
const NO_THREAD = { settled: [], plan: null, chatCostUsd: null, waitsOn: [] };
const OPEN = { closed: null, canClose: true };

interface TaskOfTrack {
  text: string;
  persona: PersonaId;
  states: readonly string[];
}

const QA_AND_STAGING: readonly TaskOfTrack[] = [
  { text: "Review it", persona: "quality", states: ["in_qa_review"] },
  { text: "Check it on staging", persona: "quality", states: ["verifying_on_staging"] },
];
const buildTasks = (persona: PersonaId): readonly TaskOfTrack[] => [
  { text: "Build it", persona, states: ["in_development"] },
  ...QA_AND_STAGING,
];
const CODE_TASKS = buildTasks("developer");
const INFRA_TASKS = buildTasks("platform");
const DESIGN_TASKS: readonly TaskOfTrack[] = [
  {
    text: "Explore designs",
    persona: "designer",
    states: ["in_design_exploration"],
  },
  { text: "You pick one", persona: "designer", states: ["waiting_for_didi"] },
  { text: "Finish the design", persona: "designer", states: ["finishing_design"] },
  ...QA_AND_STAGING,
];
const tasksOf = (track: AppNode["track"]): readonly TaskOfTrack[] => {
  if (track === "design") return DESIGN_TASKS;
  return track === "infra" ? INFRA_TASKS : CODE_TASKS;
};
/** The states in which an item has not started. */
const WAITING_STATES = new Set([
  "blocked",
  "ready_for_dev",
  "ready_for_design_exploration",
]);

/** What a request asks, when it does not say so in its own words. */
const REQUEST_TEXT: Readonly<Record<GateKind, string>> = {
  visual_approval: "Pick a design",
  new_credentials: "Approve a new credential",
  drop_data: "Approve deleting data",
  dns: "Approve an address change",
  pii_access: "Approve access to personal data",
  spend: "Approve spending",
  send_message: "Approve sending a message",
  production_deploy: "Approve a production release",
  scope: "Decide what is in scope",
  escalation: "Decide how to go on",
  playbook_rule: "Approve a new rule for the team",
  privileged_path: "Approve a protected change",
  council_question: "Answer the team's question",
};

const effectiveState = (node: AppNode): string => node.escalatedFrom ?? node.state;

const byAge = (
  a: { createdAt: Date; id: string },
  b: { createdAt: Date; id: string },
) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);

/** The items in an order where nothing comes before what blocks it, oldest first among equals. */
function inBuildOrder(items: AppNode[], edges: AppEdge[]): AppNode[] {
  const waiting = [...items].sort(byAge);
  const ordered: AppNode[] = [];
  while (waiting.length > 0) {
    const free = waiting.findIndex(
      (item) =>
        !edges.some(
          ({ type, fromNode, toNode }) =>
            (type === "blocks" || type === "design_for") &&
            toNode === item.id &&
            waiting.some(({ id }) => id === fromNode),
        ),
    );
    // The library refuses a loop of `blocks`; if one is ever stored, the oldest item goes first.
    ordered.push(...waiting.splice(Math.max(free, 0), 1));
  }
  return ordered;
}

function stepOf(item: AppNode): AppStep | null {
  const tasks = tasksOf(item.track);
  const state = effectiveState(item);
  const current =
    state === "done"
      ? tasks.length
      : WAITING_STATES.has(state)
        ? 0
        : tasks.findIndex(({ states }) => states.includes(state));
  if (current === -1) return null;
  return {
    id: item.id,
    title: item.title,
    persona: (tasks[current] ?? tasks[0])!.persona,
    tasks: tasks.map(({ text }, index) => ({
      text,
      state:
        index < current
          ? "done"
          : index === current && !WAITING_STATES.has(state)
            ? "active"
            : "todo",
    })),
  };
}

function teamOf(runs: AppRunGroup[]): PersonaId[] {
  const personas = [...runs]
    .sort((a, b) => a.firstStartedAt.getTime() - b.firstStartedAt.getTime())
    .flatMap(({ bot }) => personaOfBot(bot) ?? []);
  return [...new Set(personas)];
}

/** The request's own words, when it carries some. */
function questionOf(request: AppRequest): string {
  const { question } = payloadOf(request);
  return typeof question === "string" ? inTeamWords(question.trim()) : "";
}

function needOf(request: AppRequest, node: AppNode | undefined): AppNeed {
  const text = questionOf(request) || REQUEST_TEXT[request.kind];
  return {
    kind: "request",
    id: request.id,
    persona:
      request.kind === "visual_approval" || node?.track === "design"
        ? "designer"
        : "product",
    text,
    since: request.createdAt.toISOString(),
    request: { ...appRequestDetails(request, text), answered: request.answered },
  };
}

/** The piece of work a node belongs to: its idea, or itself when it has none. */
function rootFinder(nodes: Map<string, AppNode>, edges: AppEdge[]) {
  const parents = new Map<string, string>();
  for (const { type, fromNode, toNode } of edges) {
    if (type === "split_into") parents.set(toNode, fromNode);
    if (type === "reworks" && !parents.has(fromNode)) parents.set(fromNode, toNode);
  }
  return (id: string): string => {
    const seen = new Set<string>();
    let at = id;
    for (;;) {
      seen.add(at);
      const parent = parents.get(at);
      if (parent === undefined || !nodes.has(parent) || seen.has(parent)) return at;
      at = parent;
    }
  };
}

function stageOf(root: AppNode, outcome: WorkOutcome): AppWork["stage"] {
  if (root.type === "idea" && PLANNING_STATES.has(effectiveState(root)))
    return "planning";
  return outcome === "done" ? "done" : "building";
}

/** What each thread that has not started waits for. Work that is done holds nothing up. */
function waitsOf(
  chat: ChatRecord,
  outcomes: ReadonlyMap<string, WorkOutcome>,
  titles: ReadonlyMap<string, string>,
): AppWait[] {
  if (chat.build?.startedAnyway) return [];
  return (chat.plan.draft?.waitsOn ?? []).flatMap((workId) => {
    const outcome = outcomes.get(workId) ?? "open";
    return outcome === "done"
      ? []
      : [
          {
            workId,
            title: titles.get(workId) ?? "An older plan",
            ended: outcome === "ended",
          },
        ];
  });
}

const numberOf = (value: Json | undefined): number | null =>
  typeof value === "number" ? value : null;

function registriesOf(value: Json | undefined, slug: string): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return [];
  const own = value[slug];
  return Array.isArray(own)
    ? own.filter((host): host is string => typeof host === "string")
    : [];
}

/** The work as Didi closed it: it asks for nothing any more. */
function healthOf(all: ProjectHealth[], projectId: string): AppHealth | null {
  const found = all.find((health) => health.projectId === projectId);
  if (found === undefined) return null;
  return {
    mainPasses: found.mainPasses,
    pullRequests: found.pullRequests,
    securityHoles: found.securityHoles,
    codeFindings: found.codeFindings,
    readAt: found.readAt.toISOString(),
  };
}

const closeWork = (work: AppWork, { mark, reason, at }: Closure): AppWork =>
  mark === "archived"
    ? work
    : {
        ...work,
        needs: [],
        waitsOn: [],
        closed: { mark, reason, at: at.toISOString() },
        canClose: false,
      };

export interface AppWorkspaceResult {
  workspace: AppWorkspace;
  /** Items in a state this module does not know. They are left out, and the service logs them. */
  leftOut: { nodeId: string; state: string }[];
}

export function appWorkspace(records: AppRecords, now: Date): AppWorkspaceResult {
  const { edges, settings } = records;
  const nodes = new Map(records.nodes.map((node) => [node.id, node]));
  const rootOf = rootFinder(nodes, edges);
  const leftOut: AppWorkspaceResult["leftOut"] = [];

  const marks = marksOf(records.closures);

  const members = new Map<string, AppNode[]>();
  for (const node of records.nodes) {
    const root = rootOf(node.id);
    members.set(root, [...(members.get(root) ?? []), node]);
  }
  const requests = new Map<string, AppRequest[]>();
  for (const request of [...records.requests].sort(byAge)) {
    const root =
      request.nodeId !== null && nodes.has(request.nodeId)
        ? rootOf(request.nodeId)
        : request.id;
    requests.set(root, [...(requests.get(root) ?? []), request]);
  }

  const dated: { createdAt: Date; id: string; work: AppWork }[] = [];
  const outcomes = new Map<string, WorkOutcome>();
  for (const [rootId, all] of members) {
    const root = nodes.get(rootId)!;
    const asked = requests.get(rootId) ?? [];
    const items = all.filter(({ type }) => type === "work_item");
    const outcome = workOutcome(root, items);
    outcomes.set(rootId, withMarks(outcome, root, marks));
    if (outcome === "ended" && (asked.length === 0 || marks.ofWork(rootId))) {
      requests.delete(rootId);
      continue;
    }

    const kept = items.filter(({ state }) => state !== "cancelled");
    const steps = inBuildOrder(kept, edges).flatMap((item) => {
      const step = stepOf(item);
      if (step === null) leftOut.push({ nodeId: item.id, state: item.state });
      return step ?? [];
    });
    const ids = new Set(all.map(({ id }) => id));
    const runs = records.runs.filter(({ nodeId }) => ids.has(nodeId));
    dated.push({
      createdAt: root.createdAt,
      id: rootId,
      work: {
        id: rootId,
        projectId: root.projectId,
        title: root.title,
        stage: stageOf(root, outcome),
        working: runs.some(({ active }) => active),
        team: teamOf(runs),
        steps,
        needs: asked.map((request) => needOf(request, nodes.get(request.nodeId ?? ""))),
        ...NO_THREAD,
        ...OPEN,
      },
    });
    requests.delete(rootId);
  }

  // What is left belongs to no loaded piece of work.
  for (const [id, [request]] of requests) {
    if (request === undefined) continue;
    dated.push({
      createdAt: request.createdAt,
      id,
      work: {
        id,
        projectId: request.projectId,
        title: REQUEST_TEXT[request.kind],
        stage: "planning",
        working: false,
        team: [],
        steps: [],
        needs: [needOf(request, undefined)],
        ...NO_THREAD,
        closed: null,
        canClose: false,
      },
    });
  }

  const threads = records.chats.filter(isThread);
  const titles = new Map([
    ...threads.map(({ id, title, plan }) => [id, plan.draft?.title ?? title] as const),
    ...records.nodes.map(({ id, title }) => [id, title] as const),
  ]);
  for (const { id, projectId } of threads)
    if (!outcomes.has(id))
      outcomes.set(id, withMarks("open", { id, projectId }, marks));
  for (const chat of threads) {
    const built = dated.find(({ id }) => id === chat.id);
    if (built !== undefined) built.work = withThread(built.work, chat);
    // An idea that is known and not shown was cancelled, and its thread goes with it.
    else if (!members.has(chat.id))
      dated.push({
        createdAt: chat.createdAt,
        id: chat.id,
        work: { ...threadWork(chat), waitsOn: waitsOf(chat, outcomes, titles) },
      });
  }

  const works = dated
    .filter(({ work }) => marks.ofProject(work.projectId) === undefined)
    .sort((a, b) => byAge(b, a))
    .map(({ id, work }) => {
      const closure = marks.ofWork(id);
      if (closure !== undefined) return closeWork(work, closure);
      return work.stage === "done" ? { ...work, canClose: false } : work;
    });

  const docsHosts = settings.trusted_docs_hosts;
  return {
    leftOut,
    workspace: {
      today: torontoDay(now),
      projects: records.projects.map((project) => ({
        id: project.id,
        name: project.name,
        repository: `${PROJECT_OWNER}/${project.slug}`,
        hosting:
          project.deployTarget === "cluster" ? "Foreman's own cluster" : "Cloudflare",
        hasFileStorage: project.objectStorage,
        packageRegistries: registriesOf(
          settings[PACKAGE_REGISTRIES_SETTING],
          project.slug,
        ),
        paused: isPausedIn(settings[PAUSED_PROJECTS_KEY], project.id),
        archivedAt: marks.ofProject(project.id)?.at.toISOString() ?? null,
        health: healthOf(records.health, project.id),
      })),
      works,
      conversations: Object.fromEntries(
        records.chats.map(({ id, events, projectTaps }) => [
          id,
          appConversation(events, projectTaps),
        ]),
      ),
      settings: {
        paused: settings.kill_switch === true,
        dryRun: settings.dry_run === true,
        stuckAfterMinutes: numberOf(settings.stall_phone_alert_after_minutes),
        failedTries: numberOf(settings.failure_threshold),
        dailySpendUsd: numberOf(settings.daily_spend_call_usd),
        docsSites: Array.isArray(docsHosts) ? docsHosts.length : 0,
      },
      ...appInsights(records.insights, now),
    },
  };
}

/** Whether a state is an escalated one, whose earlier state the app shows instead. */
export const isEscalated = (state: string): boolean => ESCALATED_STATES.has(state);

// The weekly model test's chat cases (ADR 0141): one turn of Didi's chat, in the main chat or in a
// thread, where the persona whose turn it is speaks. A case gives the conversation so far and what
// the turn reads of the projects, in a short form; `chatCaseChat` and `chatCaseWorkspace` make the
// stored forms of it that the app's service has (src/core/chat-question.ts).
//
// What a right turn does is a list of acts, read from the form the model filled in
// (./chat-scoring.ts), and the points its text has to name. No model judges a turn, so a case
// cannot say that an answer is well put, only that it does and names what it should.
import type { ChatQuestionInput, ChatWorkspace } from "../core/chat-question.ts";
import {
  nextTurn,
  type ChatEntry,
  type ChatEvent,
  type ChatPlan,
} from "../core/chat.ts";
import { PERSONAS, type PersonaId } from "../core/personas.ts";
import type { AppWork } from "../core/app-workspace.ts";
import { CHAT_ACTS, type ChatAct } from "../core/eval-facts.ts";
import type { CaseReader } from "./case-reader.ts";

export interface ChatCaseProject {
  id: string;
  name: string;
  slug: string;
  /** Its pull requests that fail their checks. */
  failing: { number: number; title: string; isUpdate: boolean }[];
}

const STAGES = ["planning", "ready", "building", "done"] as const;

export interface ChatCaseWork {
  id: string;
  project: string;
  title: string;
  stage: AppWork["stage"];
  /** What it needs from Didi now. */
  needs: string[];
}

export interface ChatCaseThread {
  id: string;
  project: string;
  title: string;
  plan: ChatPlan;
  /** The summary of the project's code its personas read. */
  codeSummary: string;
}

export interface ChatInput {
  today: string;
  projects: ChatCaseProject[];
  works: ChatCaseWork[];
  /** Null for the main chat. */
  thread: ChatCaseThread | null;
  conversation: ChatEntry[];
}

export interface ChatExpected {
  /** Everything the turn has to do. */
  does: ChatAct[];
  /** What it must not do. */
  doesNot: ChatAct[];
  /** The project its new thread belongs to. */
  project: string | null;
  /** The work it has to show, among what it shows. */
  works: string[];
  /** Whom it may ask, when it has to ask somebody. */
  asks: PersonaId[];
  /** Whether its plan changes what people see. */
  changesUi: boolean | null;
  /** The points its words have to name: one of the phrases of each. */
  names: string[][];
  why: string;
}

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function readConversation(r: CaseReader, value: unknown): ChatEntry[] {
  return r.list(value, "input.conversation", 1).map((raw, index): ChatEntry => {
    const at = `input.conversation[${index}]`;
    const [kind] = Object.keys(r.mapping(raw, at));
    if (kind === "didi") {
      const f = r.object(raw, at, ["didi"]);
      return { kind: "didi", text: r.text(f.didi, `${at}.didi`) };
    }
    if (kind === "asked") {
      const f = r.object(raw, at, ["asked", "by", "reason"]);
      return {
        kind: "asked",
        persona: r.oneOf(f.asked, `${at}.asked`, PERSONAS),
        by: r.oneOf(f.by, `${at}.by`, PERSONAS),
        reason: r.text(f.reason, `${at}.reason`),
        seen: index,
      };
    }
    const persona = r.oneOf(kind, at, PERSONAS);
    const f = r.object(raw, at, [persona], ["choices", "recommended"]);
    return {
      kind: "persona",
      persona,
      text: r.text(f[persona], `${at}.${persona}`),
      ...(f.choices === undefined
        ? {}
        : {
            choices: {
              options: r.texts(f.choices, `${at}.choices`, 2),
              ...(f.recommended === undefined
                ? {}
                : {
                    recommended: r.wholeNumber(f.recommended, `${at}.recommended`, 0),
                  }),
            },
          }),
      seen: index,
    };
  });
}

function readThread(r: CaseReader, value: unknown): ChatCaseThread {
  const at = "input.thread";
  const f = r.object(
    value,
    at,
    ["id", "project", "title", "codeSummary"],
    ["settled", "plan"],
  );
  const draft =
    f.plan === undefined
      ? null
      : r.object(f.plan, `${at}.plan`, [
          "title",
          "plan",
          "productDirection",
          "changesUi",
        ]);
  return {
    id: r.matching(f.id, `${at}.id`, ID, "a short id"),
    project: r.matching(f.project, `${at}.project`, ID, "a short id"),
    title: r.text(f.title, `${at}.title`),
    codeSummary: r.text(f.codeSummary, `${at}.codeSummary`),
    plan: {
      settled: r
        .texts(f.settled ?? [], `${at}.settled`)
        .map((text) => ({ persona: "product", text })),
      draft: draft && {
        title: r.text(draft.title, `${at}.plan.title`),
        plan: r.text(draft.plan, `${at}.plan.plan`),
        productDirection: r.text(draft.productDirection, `${at}.plan.productDirection`),
        changesUi: r.flag(draft.changesUi, `${at}.plan.changesUi`),
      },
      ready: false,
    },
  };
}

function readInput(r: CaseReader, value: unknown): ChatInput {
  const f = r.object(
    value,
    "input",
    ["today", "projects", "works", "conversation"],
    ["thread"],
  );
  const projects = r.list(f.projects, "input.projects", 1).map((raw, i) => {
    const at = `input.projects[${i}]`;
    const p = r.object(raw, at, ["id", "name", "slug"], ["failing"]);
    return {
      id: r.matching(p.id, `${at}.id`, ID, "a short id"),
      name: r.text(p.name, `${at}.name`),
      slug: r.matching(p.slug, `${at}.slug`, ID, "a short name"),
      failing: r.list(p.failing ?? [], `${at}.failing`).map((pull, j) => {
        const where = `${at}.failing[${j}]`;
        const q = r.object(pull, where, ["number", "title", "isUpdate"]);
        return {
          number: r.wholeNumber(q.number, `${where}.number`, 1),
          title: r.text(q.title, `${where}.title`),
          isUpdate: r.flag(q.isUpdate, `${where}.isUpdate`),
        };
      }),
    };
  });
  const isProject = (id: string, at: string) => {
    if (!projects.some((p) => p.id === id)) r.fail(at, "must be a project of the case");
    return id;
  };
  const works = r.list(f.works, "input.works").map((raw, i) => {
    const at = `input.works[${i}]`;
    const w = r.object(raw, at, ["id", "project", "title", "stage"], ["needs"]);
    return {
      id: r.matching(w.id, `${at}.id`, ID, "a short id"),
      project: isProject(r.text(w.project, `${at}.project`), `${at}.project`),
      title: r.text(w.title, `${at}.title`),
      stage: r.oneOf(w.stage, `${at}.stage`, STAGES),
      needs: r.texts(w.needs ?? [], `${at}.needs`),
    };
  });
  const thread = f.thread === undefined ? null : readThread(r, f.thread);
  if (thread) isProject(thread.project, "input.thread.project");
  return {
    today: r.matching(f.today, "input.today", DAY, "a date as YYYY-MM-DD"),
    projects,
    works,
    thread,
    conversation: readConversation(r, f.conversation),
  };
}

export function readChatCase(
  r: CaseReader,
  input: unknown,
  expected: unknown,
): { input: ChatInput; expected: ChatExpected } {
  const chatInput = readInput(r, input);
  if (nextTurn(chatEvents(chatInput)) === null)
    r.fail("input.conversation", "leaves nobody to speak");
  const e = r.object(
    expected,
    "expected",
    ["does", "why"],
    ["doesNot", "project", "works", "asks", "changesUi", "names"],
  );
  const acts = (value: unknown, at: string) =>
    r.list(value ?? [], at).map((act, i) => r.oneOf(act, `${at}[${i}]`, CHAT_ACTS));
  const does = acts(e.does, "expected.does");
  const chatExpected: ChatExpected = {
    does,
    doesNot: acts(e.doesNot, "expected.doesNot"),
    project: r.optionalText(e.project, "expected.project"),
    works: r.texts(e.works ?? [], "expected.works"),
    asks: r
      .list(e.asks ?? [], "expected.asks")
      .map((id, i) => r.oneOf(id, `expected.asks[${i}]`, PERSONAS)),
    changesUi:
      e.changesUi === undefined ? null : r.flag(e.changesUi, "expected.changesUi"),
    names: r
      .list(e.names ?? [], "expected.names")
      .map((phrases, i) => r.texts(phrases, `expected.names[${i}]`, 1)),
    why: r.text(e.why, "expected.why"),
  };
  const needs = (act: ChatAct, given: boolean, field: string) => {
    if (given && !does.includes(act))
      r.fail(`expected.${field}`, `is given only with ${act} in expected.does`);
  };
  needs("open_thread", chatExpected.project !== null, "project");
  needs("show_work", chatExpected.works.length > 0, "works");
  needs("ask_persona", chatExpected.asks.length > 0, "asks");
  needs("write_plan", chatExpected.changesUi !== null, "changesUi");
  if (does.some((act) => chatExpected.doesNot.includes(act)))
    r.fail("expected.doesNot", "names an act of expected.does");
  const known = (ids: string[], all: { id: string }[], at: string) => {
    if (!ids.every((id) => all.some((one) => one.id === id)))
      r.fail(at, "must name what the case holds");
  };
  if (chatExpected.project !== null)
    known([chatExpected.project], chatInput.projects, "expected.project");
  known(chatExpected.works, chatInput.works, "expected.works");
  return { input: chatInput, expected: chatExpected };
}

// ---- The stored forms ----------------------------------------------------------------------------

/** The conversation as stored events, one second apart. */
export const chatEvents = ({ today, conversation }: ChatInput): ChatEvent[] =>
  conversation.map((entry, index) => ({
    ...entry,
    id: `event-${index + 1}`,
    seq: index + 1,
    at: new Date(Date.parse(`${today}T12:00:00Z`) + index * 1000),
  }));

/** The conversation as the service reads it from the database. */
export function chatCaseChat(input: ChatInput): ChatQuestionInput["chat"] {
  const { thread } = input;
  return {
    id: thread?.id ?? "main",
    projectId: thread?.project ?? null,
    title: thread?.title ?? "Foreman",
    events: chatEvents(input),
    plan: thread?.plan ?? { settled: [], draft: null, ready: false },
    build: null,
    projectTaps: [],
  };
}

/** What the turn reads of the projects, as the service works it out. */
export function chatCaseWorkspace(input: ChatInput): ChatWorkspace {
  const { today, projects, works } = input;
  const at = `${today}T00:00:00.000Z`;
  return {
    today,
    projects: projects.map(({ id, name, slug, failing }) => ({
      id,
      name,
      repository: `didi-build/${slug}`,
      hosting: "Foreman's cluster",
      hasFileStorage: false,
      packageRegistries: [],
      paused: false,
      archivedAt: null,
      health: {
        mainPasses: true,
        pullRequests: failing.map((pull) => ({ ...pull, openedAt: at, passes: false })),
        securityHoles: 0,
        codeFindings: 0,
        readAt: at,
      },
    })),
    works: works.map(({ id, project, title, stage, needs }) => ({
      id,
      projectId: project,
      title,
      stage,
      working: false,
      team: ["product"],
      steps: [],
      needs: needs.map((text, index) => ({
        kind: "question",
        id: `${id}-need-${index + 1}`,
        persona: "product",
        text,
        since: at,
      })),
      settled: [],
      plan: null,
      chatCostUsd: null,
      waitsOn: [],
      closed: null,
      canClose: stage !== "done",
    })),
    costs: [],
    settings: {
      paused: false,
      dryRun: false,
      stuckAfterMinutes: null,
      failedTries: null,
      dailySpendUsd: null,
      docsSites: 0,
    },
  };
}

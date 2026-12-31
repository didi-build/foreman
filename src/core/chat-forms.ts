// The one form a chat's model call fills in (ADR 0128, D-592), and what plain code makes of it.
// The schemas stay in the subset every provider takes (./output-schema.ts), so the bounds are
// checked here. A problem names a field or a rule and never a value, since the model hears it.
import {
  hasOpenChoices,
  notReadyBecause,
  type ChatCard,
  type ChatChoices,
  type ChatEntry,
  type ChatEvent,
  type ChatPlan,
  type ChatPlanDraft,
  type NextTurn,
} from "./chat.ts";
import { outputProblem, type OutputSchema } from "./output-schema.ts";
import { PERSONAS, type PersonaId } from "./personas.ts";
import { RESERVED_SLUG } from "./new-project.ts";
import { PLAN_LIMITS } from "./plans.ts";
import {
  DISPLAY_NAME_MAX_CHARS,
  isProjectDisplayName,
  isProjectEntrySlug,
  isProjectPurpose,
} from "./project-entry.ts";
import type { ProjectProposal } from "./project-proposals.ts";
import { DESCRIPTION_MAX_CHARS } from "./project-repository.ts";

export const FORM_LIMITS = {
  textChars: 4_000,
  minOptions: 2,
  maxOptions: 4,
  optionChars: 120,
  reasonChars: 300,
  titleChars: 100,
  cards: 5,
  newlySettled: 15,
  settled: 40,
  settledChars: 300,
  waitsOn: 5,
} as const;

const CHOICES = {
  type: "object",
  description:
    "Only when you ask Didi to choose: 2 to 4 short answers to tap. Didi can always write something else instead.",
  additionalProperties: false,
  required: ["options"],
  properties: {
    options: { type: "array", items: { type: "string" } },
    recommended: {
      type: "integer",
      description: "The position of the answer you would pick, counted from 0.",
    },
  },
};

export const MAIN_FORM: OutputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["text"],
  properties: {
    text: {
      type: "string",
      description:
        "What you say to Didi, in plain text: at most 40 words, and no list of choices.",
    },
    choices: CHOICES,
    works: {
      type: "array",
      description:
        "The ids of the pieces of work your answer is about, from the status list. At most 5. Each shows as a card, so do not repeat its details in the text.",
      items: { type: "string" },
    },
    showCosts: {
      type: "boolean",
      description: "True to show the card with this week's costs.",
    },
    openThread: {
      type: "object",
      description:
        "Only when Didi brings a new idea or asks for a fix or a change, and you know its project: opens a thread where it is planned.",
      additionalProperties: false,
      required: ["projectId", "title", "didisMessages"],
      properties: {
        projectId: { type: "string", description: "A project's id from the list." },
        title: { type: "string", description: "The idea in three to eight words." },
        didisMessages: {
          type: "integer",
          description:
            "How many of Didi's latest messages the thread starts with, so that the idea itself is among them. 1 when the last one holds the whole idea.",
        },
      },
    },
    newProject: {
      type: "object",
      description:
        "Only when Didi's idea needs a project of its own: shows a card with a button that creates it. Send the whole card again when Didi corrects it.",
      additionalProperties: false,
      required: [
        "name",
        "slug",
        "purpose",
        "personalData",
        "files",
        "ideaTitle",
        "didisMessages",
      ],
      properties: {
        name: { type: "string", description: "The project's name, as people see it." },
        slug: {
          type: "string",
          description:
            "The name in the web address: at most 47 lowercase letters, digits and single hyphens. It can never change.",
        },
        purpose: {
          type: "string",
          description: "What it is for, in one line that anyone may read.",
        },
        personalData: {
          type: "boolean",
          description:
            "Whether it holds anything about people, such as names, email addresses or accounts. True when you are not sure.",
        },
        files: {
          type: "boolean",
          description: "Whether people store photos or files in it.",
        },
        ideaTitle: {
          type: "string",
          description: "The first thing to build, in three to eight words.",
        },
        didisMessages: {
          type: "integer",
          description:
            "How many of Didi's latest messages the first plan starts with, so that the idea itself is among them.",
        },
      },
    },
  },
};

const THREAD_TEXT = {
  type: "string",
  description:
    "What you say in the thread, in plain text: at most 60 words, and no list of choices.",
};

export const THREAD_FORM: OutputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["text"],
  properties: {
    text: THREAD_TEXT,
    choices: CHOICES,
    settled: {
      type: "array",
      description:
        "Only what Didi decided in their last message, one short sentence each. Never a point that is already in the list, and never something Didi has not said or chosen.",
      items: { type: "string" },
    },
    noLongerSettled: {
      type: "array",
      description:
        "The numbers of settled points that Didi has just changed or taken back.",
      items: { type: "integer" },
    },
    plan: {
      type: "object",
      description:
        "Product only. The whole plan as it now stands, when it is new or has changed.",
      additionalProperties: false,
      required: ["title", "plan", "productDirection", "changesUi"],
      properties: {
        title: { type: "string", description: "One line." },
        plan: {
          type: "string",
          description:
            "What will be built, what is out of scope, the order, the constraints and how success is judged.",
        },
        productDirection: {
          type: "string",
          description: "What this is for and for whom, in Didi's sense.",
        },
        changesUi: {
          type: "boolean",
          description: "True when any screen or anything people see changes.",
        },
        waitsOn: {
          type: "array",
          description:
            "Only when this plan cannot be built before other work is done: the ids of that work, from the lists you are given. Name them again each time you write the plan.",
          items: { type: "string" },
        },
      },
    },
    ready: {
      type: "boolean",
      description:
        "Product only. True when the plan can be built as it stands and nothing is open.",
    },
    ask: {
      type: "object",
      description: "Asks one other persona to speak next.",
      additionalProperties: false,
      required: ["persona", "reason"],
      properties: {
        persona: { type: "string", enum: [...PERSONAS] },
        reason: { type: "string", description: "One line that Didi also sees." },
      },
    },
  },
};

/** After "Build it" the plan is fixed, so all a persona can do in the thread is talk (D-600). */
export const BUILT_FORM: OutputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["text"],
  properties: { text: THREAD_TEXT },
};

/** What a turn adds. The events get their ids and order from the store. */
export interface TurnResult {
  entries: ChatEntry[];
  /** The next version of the plan card, when the turn changed it. */
  plan?: ChatPlan;
  openThread?: ThreadOpening;
}

export interface ThreadOpening {
  projectId: string;
  title: string;
  /** Didi's own words that the thread starts with. */
  opening: string;
}

export type FormReading = { result: TurnResult } | { problem: string };

/** Refuses a form. Caught by `reading`, which turns it into the problem. */
class FormProblem extends Error {}

const refuse = (problem: string): never => {
  throw new FormProblem(problem);
};

interface RawForm {
  text: string;
  choices?: ChatChoices;
}

interface RawMainForm extends RawForm {
  works?: string[];
  showCosts?: boolean;
  openThread?: { projectId: string; title: string; didisMessages: number };
  newProject?: {
    name: string;
    slug: string;
    purpose: string;
    personalData: boolean;
    files: boolean;
    ideaTitle: string;
    didisMessages: number;
  };
}

interface RawThreadForm extends RawForm {
  settled?: string[];
  noLongerSettled?: number[];
  plan?: ChatPlanDraft;
  ready?: boolean;
  ask?: { persona: PersonaId; reason: string };
}

/** The text without outer white space, within its bound. */
function textOf(value: string, field: string, max: number): string {
  const text = value.trim();
  if (text === "") refuse(`${field} is empty`);
  if (text.length > max) refuse(`${field} is longer than ${max} characters`);
  return text;
}

function lineOf(value: string, field: string, max: number): string {
  return textOf(value.replace(/\s+/g, " "), field, max);
}

function choicesOf(raw: ChatChoices | undefined): { choices?: ChatChoices } {
  // Some models send an empty list where they mean no question.
  if (raw === undefined || raw.options.length === 0) return {};
  const { minOptions, maxOptions, optionChars } = FORM_LIMITS;
  if (raw.options.length < minOptions || raw.options.length > maxOptions)
    refuse(`choices.options does not have ${minOptions} to ${maxOptions} answers`);
  const options = raw.options.map((option, index) =>
    // The app marks the recommended one itself.
    lineOf(
      option.replace(/\s*\(recommended\)\s*$/i, ""),
      `choices.options[${index}]`,
      optionChars,
    ),
  );
  if (new Set(options).size !== options.length)
    refuse("choices.options has the same answer twice");
  const { recommended } = raw;
  if (recommended === undefined) return { choices: { options } };
  if (options[recommended] === undefined)
    refuse("choices.recommended is not the position of an answer");
  return { choices: { options, recommended } };
}

function reading<Raw>(
  schema: OutputSchema,
  answer: string,
  read: (form: Raw) => TurnResult,
): FormReading {
  let form: unknown;
  try {
    form = JSON.parse(answer);
  } catch {
    return { problem: "it was not JSON" };
  }
  const problem = outputProblem(schema, form);
  if (problem !== null) return { problem };
  try {
    return { result: read(form as Raw) };
  } catch (error) {
    if (error instanceof FormProblem) return { problem: error.message };
    throw error;
  }
}

/** The last event a call has read. */
const seenIn = (events: readonly ChatEvent[]): number => events.at(-1)?.seq ?? 0;

export interface MainContext {
  /** Everything the call has read. */
  events: readonly ChatEvent[];
  projectIds: ReadonlySet<string>;
  /** The short names Foreman has, those of archived projects too. */
  projectSlugs: ReadonlySet<string>;
  workIds: ReadonlySet<string>;
}

/** Didi's own words, which a thread starts with. */
function openingOf(
  events: readonly ChatEvent[],
  count: number,
  field: "openThread" | "newProject",
): string {
  const messages = events.flatMap((event) =>
    event.kind === "didi" ? [event.text] : [],
  );
  if (count < 1 || count > messages.length)
    refuse(`${field}.didisMessages is not a number of messages Didi wrote`);
  return messages.slice(-count).join("\n\n");
}

/** Checks a proposed project by the project file's own rules, so its tap can only fail outside. */
function proposalOf(
  raw: NonNullable<RawMainForm["newProject"]>,
  { events, projectSlugs }: MainContext,
): ProjectProposal {
  const { slug, personalData, files } = raw;
  const displayName = raw.name.trim();
  const purpose = raw.purpose.trim();
  if (!isProjectEntrySlug(slug))
    refuse(
      "newProject.slug is not 1 to 47 lowercase letters, digits and single hyphens, with a letter or digit at each end",
    );
  if (slug === RESERVED_SLUG || projectSlugs.has(slug))
    refuse("newProject.slug is the short name of a project that exists");
  if (!isProjectDisplayName(displayName))
    refuse(
      `newProject.name is not one line of 1 to ${DISPLAY_NAME_MAX_CHARS} characters`,
    );
  if (!isProjectPurpose(purpose))
    refuse(
      `newProject.purpose is not one line of 1 to ${DESCRIPTION_MAX_CHARS} characters`,
    );
  return {
    slug,
    displayName,
    purpose,
    collectsPersonalData: personalData,
    objectStorage: files,
    idea: {
      title: lineOf(raw.ideaTitle, "newProject.ideaTitle", FORM_LIMITS.titleChars),
      opening: openingOf(events, raw.didisMessages, "newProject"),
    },
  };
}

/** Reads Product's turn in the main chat. */
export function readMainForm(answer: string, context: MainContext): FormReading {
  const { events } = context;
  return reading<RawMainForm>(MAIN_FORM, answer, (form) => {
    const text = textOf(form.text, "text", FORM_LIMITS.textChars);
    const { choices } = choicesOf(form.choices);
    const named = [...new Set(form.works ?? [])];
    if (named.some((id) => !context.workIds.has(id)))
      refuse("works names an id that is not in the status list");
    // An answer is worth more than its sixth card, so the rest is left out.
    const works = named.slice(0, FORM_LIMITS.cards);
    const { newProject } = form;
    if (newProject !== undefined && choices !== undefined)
      refuse("newProject shows a card while choices still asks Didi something");
    if (newProject !== undefined && form.openThread !== undefined)
      refuse("newProject and openThread are both set, and an idea has one project");
    const cards: ChatCard[] = [
      ...(newProject === undefined
        ? []
        : [{ kind: "newProject", proposal: proposalOf(newProject, context) } as const]),
      ...works.map((workId): ChatCard => ({ kind: "work", workId })),
      ...(form.showCosts === true ? [{ kind: "cost" } as const] : []),
    ];
    const said = { kind: "persona", persona: "product", seen: seenIn(events) } as const;
    // A message holds one card, so each further card is a message of its own.
    const [first, ...rest] = cards;
    const entries: ChatEntry[] = [
      {
        ...said,
        text,
        ...(first ? { card: first } : {}),
        ...(choices ? { choices } : {}),
      },
      ...rest.map((card): ChatEntry => ({ ...said, text: "", card })),
    ];
    if (form.openThread === undefined) return { entries };
    if (!context.projectIds.has(form.openThread.projectId))
      refuse("openThread.projectId is not in the list of projects");
    if (choices !== undefined)
      refuse("openThread opens a thread while choices still asks Didi something");
    const { projectId, didisMessages } = form.openThread;
    return {
      entries,
      openThread: {
        projectId,
        title: lineOf(
          form.openThread.title,
          "openThread.title",
          FORM_LIMITS.titleChars,
        ),
        opening: openingOf(events, didisMessages, "openThread"),
      },
    };
  });
}

export interface ThreadContext {
  /** Everything the call has read. */
  events: readonly ChatEvent[];
  plan: ChatPlan;
  turn: NextTurn;
  /** The work its plan may wait for (./plan-waits.ts). */
  canWaitFor: ReadonlySet<string>;
}

/** The work a plan waits for, each named once. */
function waitsOnOf(
  raw: string[] | undefined,
  allowed: ReadonlySet<string>,
): Pick<ChatPlanDraft, "waitsOn"> {
  const waitsOn = [...new Set(raw ?? [])];
  if (waitsOn.length > FORM_LIMITS.waitsOn)
    refuse(`plan.waitsOn names more than ${FORM_LIMITS.waitsOn} pieces of work`);
  if (waitsOn.some((id) => !allowed.has(id)))
    refuse(
      "plan.waitsOn names an id that is not in the lists, or work that itself waits for this plan",
    );
  // Left out when empty, so the hash of a plan that waits for nothing stays as it was.
  return waitsOn.length > 0 ? { waitsOn } : {};
}

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** Reads a persona's turn in a thread whose plan is being built. */
export const readBuiltForm = (answer: string, context: ThreadContext): FormReading =>
  reading<RawForm>(BUILT_FORM, answer, (form) => ({
    entries: [
      {
        kind: "persona",
        persona: context.turn.speaker,
        text: textOf(form.text, "text", FORM_LIMITS.textChars),
        seen: seenIn(context.events),
      },
    ],
  }));

/** Reads one persona's turn in a thread. */
export function readThreadForm(answer: string, context: ThreadContext): FormReading {
  const { events, plan, turn } = context;
  const { speaker } = turn;
  return reading<RawThreadForm>(THREAD_FORM, answer, (form) => {
    const seen = seenIn(events);
    const text = textOf(form.text, "text", FORM_LIMITS.textChars);
    const { choices } = choicesOf(form.choices);
    if (choices !== undefined && hasOpenChoices(events))
      refuse("choices asks a second question while one still waits for Didi");

    const { ask } = form;
    if (ask !== undefined) {
      if (ask.persona === speaker) refuse("ask.persona is you");
      if (turn.last)
        refuse("ask is set, and Didi has to write before anyone else speaks");
      if (choices !== undefined)
        refuse("ask and choices are both set, and only one can come next");
    }

    if (speaker !== "product" && form.plan !== undefined)
      refuse("plan is set, and only Product writes the plan");
    const draft = form.plan
      ? {
          title: lineOf(form.plan.title, "plan.title", PLAN_LIMITS.titleChars),
          plan: textOf(form.plan.plan, "plan.plan", PLAN_LIMITS.planChars),
          productDirection: textOf(
            form.plan.productDirection,
            "plan.productDirection",
            PLAN_LIMITS.directionChars,
          ),
          changesUi: form.plan.changesUi,
          ...waitsOnOf(form.plan.waitsOn, context.canWaitFor),
        }
      : plan.draft;

    const dropped = new Set(form.noLongerSettled ?? []);
    if ([...dropped].some((number) => plan.settled[number - 1] === undefined))
      refuse("noLongerSettled names a number that is not in the list");
    const added = form.settled ?? [];
    if (added.length > FORM_LIMITS.newlySettled)
      refuse(`settled has more than ${FORM_LIMITS.newlySettled} points`);
    const settled = plan.settled.filter((_, index) => !dropped.has(index + 1));
    for (const [index, point] of added.entries()) {
      // A model that repeats the list repeats its numbers too.
      const line = point.replace(/^\s*\d+\.\s+/, "");
      const text = lineOf(line, `settled[${index}]`, FORM_LIMITS.settledChars);
      const isKnown = settled.some(
        (known) => known.text.toLowerCase() === text.toLowerCase(),
      );
      if (!isKnown) settled.push({ persona: speaker, text });
    }
    if (settled.length > FORM_LIMITS.settled)
      refuse(`settled would hold more than ${FORM_LIMITS.settled} points`);

    const changed = !same(settled, plan.settled) || !same(draft, plan.draft);
    let ready = plan.ready && !changed;
    if (speaker === "product") {
      ready = form.ready === true;
      if (ready) {
        if (choices !== undefined || ask !== undefined)
          refuse("ready is true while something is still asked");
        const missing = notReadyBecause(draft, events);
        if (missing !== null) refuse(missing);
      }
    } else if (form.ready === true) refuse("ready is set, and only Product says so");

    // Words alone start nothing, and the thread would stand still without Didi knowing why.
    const lastSpoke = events
      .flatMap((event) => (event.kind === "persona" ? [event] : []))
      .at(-1);
    const isAnswerToDidi =
      lastSpoke !== undefined &&
      events.some(({ kind, seq }) => kind === "didi" && seq > lastSpoke.seen);
    if (
      speaker === "product" &&
      !isAnswerToDidi &&
      !turn.last &&
      ask === undefined &&
      choices === undefined &&
      !ready &&
      !/[?？؟]/.test(text)
    )
      refuse(
        "nothing comes next: fill in ask, put a question to Didi, or send the plan with ready true",
      );

    const entries: ChatEntry[] = [
      {
        kind: "persona",
        persona: speaker,
        text,
        ...(choices ? { choices } : {}),
        seen,
      },
    ];
    if (ask !== undefined)
      entries.push({
        kind: "asked",
        persona: ask.persona,
        by: speaker,
        reason: lineOf(ask.reason, "ask.reason", FORM_LIMITS.reasonChars),
        seen,
      });
    return changed || ready !== plan.ready
      ? { entries, plan: { settled, draft, ready } }
      : { entries };
  });
}

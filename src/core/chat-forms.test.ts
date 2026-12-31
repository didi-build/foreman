import { describe, expect, it } from "vitest";

import {
  FORM_LIMITS,
  MAIN_FORM,
  readMainForm,
  readThreadForm,
  THREAD_FORM,
  type ThreadContext,
} from "./chat-forms.ts";
import { asked, chatEvents, didi, said } from "./chat-testing.ts";
import { NO_PLAN, type ChatPlan } from "./chat.ts";
import { outputSchemaProblems } from "./output-schema.ts";

const DRAFT = {
  title: "Search",
  plan: "Add a search box.",
  productDirection: "Find a note fast.",
  changesUi: false,
};

it("asks for its forms in the subset of schemas every provider takes", () => {
  expect(outputSchemaProblems(MAIN_FORM, "main")).toEqual([]);
  expect(outputSchemaProblems(THREAD_FORM, "thread")).toEqual([]);
});

const NEW_PROJECT = {
  name: " Garden Notes ",
  slug: "garden-notes",
  purpose: "Shared notes for a garden club.",
  personalData: true,
  files: false,
  ideaTitle: "Share notes",
  didisMessages: 2,
};

const WORKS = ["w1", "w2", "w3", "w4", "w5", "w6", "w7"];

describe("Product's turn in the main chat", () => {
  const read = (form: unknown) =>
    readMainForm(typeof form === "string" ? form : JSON.stringify(form), {
      events: chatEvents(
        didi("Search my notes"),
        said("product", 1, "Which project?"),
        said("product", 1, ""),
        didi("Notes"),
      ),
      projectIds: new Set(["p1"]),
      projectSlugs: new Set(["notes"]),
      workIds: new Set(WORKS),
    });
  const product = { kind: "persona", persona: "product", seen: 4 };

  it("is a message, with a further message for each further card", () => {
    expect(
      read({ text: " Two things. ", works: ["w1", "w2"], showCosts: true }),
    ).toEqual({
      result: {
        entries: [
          { ...product, text: "Two things.", card: { kind: "work", workId: "w1" } },
          { ...product, text: "", card: { kind: "work", workId: "w2" } },
          { ...product, text: "", card: { kind: "cost" } },
        ],
      },
    });
  });

  it("shows the first five cards of an answer that names more", () => {
    const reading = read({ text: "Seven things.", works: WORKS });
    expect(reading).toHaveProperty("result.entries.length", 5);
  });

  it("opens a thread in a project that exists", () => {
    const openThread = {
      projectId: "p1",
      title: "Search  the\nnotes",
      didisMessages: 2,
    };
    expect(read({ text: "It is open.", openThread })).toMatchObject({
      result: {
        openThread: {
          projectId: "p1",
          title: "Search the notes",
          opening: "Search my notes\n\nNotes",
        },
      },
    });
  });

  it("proposes a project as a card that keeps Didi's words", () => {
    expect(read({ text: "Is the name right?", newProject: NEW_PROJECT })).toEqual({
      result: {
        entries: [
          {
            ...product,
            text: "Is the name right?",
            card: {
              kind: "newProject",
              proposal: {
                slug: "garden-notes",
                displayName: "Garden Notes",
                purpose: "Shared notes for a garden club.",
                collectsPersonalData: true,
                objectStorage: false,
                idea: {
                  title: "Share notes",
                  opening: "Search my notes\n\nNotes",
                },
              },
            },
          },
        ],
      },
    });
  });

  it.each([
    ["no JSON", "Hello", "it was not JSON"],
    ["no text", { text: " " }, "text is empty"],
    ["an unknown field", { text: "a", approve: true }, "does not allow"],
    ["an unknown piece of work", { text: "a", works: ["w9"] }, "works names an id"],
    [
      "an unknown project",
      { text: "a", openThread: { projectId: "p9", title: "b", didisMessages: 1 } },
      "openThread.projectId",
    ],
    [
      "a thread while asking which project",
      {
        text: "a",
        choices: { options: ["Notes", "Clock"] },
        openThread: { projectId: "p1", title: "b", didisMessages: 1 },
      },
      "still asks",
    ],
    [
      "a thread that starts with more than Didi wrote",
      { text: "a", openThread: { projectId: "p1", title: "b", didisMessages: 3 } },
      "openThread.didisMessages",
    ],
    [
      "a project while asking something else",
      { text: "a", newProject: NEW_PROJECT, choices: { options: ["Yes", "No"] } },
      "still asks",
    ],
    [
      "a project and a thread in another one",
      {
        text: "a",
        newProject: NEW_PROJECT,
        openThread: { projectId: "p1", title: "b", didisMessages: 1 },
      },
      "one project",
    ],
    ["one choice", { text: "a", choices: { options: ["Yes"] } }, "2 to 4"],
    [
      "a recommendation that is not there",
      { text: "a", choices: { options: ["Yes", "No"], recommended: 2 } },
      "choices.recommended",
    ],
  ])("is refused with %s", (_what, form, problem) => {
    const result = read(form);
    expect(result).toHaveProperty("problem", expect.stringContaining(problem));
  });

  it.each([
    ["whose short name is no address", { slug: "Garden--Notes" }, "slug is not"],
    ["with a name that is taken", { slug: "notes" }, "a project that exists"],
    ["with Foreman's own name", { slug: "foreman" }, "a project that exists"],
    ["with no name", { name: " " }, "newProject.name"],
    ["with a purpose on two lines", { purpose: "a\nb" }, "newProject.purpose"],
    ["with words Didi never wrote", { didisMessages: 3 }, "newProject.didis"],
  ])("is refused with a project %s", (_what, over, problem) => {
    const result = read({ text: "a", newProject: { ...NEW_PROJECT, ...over } });
    expect(result).toHaveProperty("problem", expect.stringContaining(problem));
  });

  it("leaves marking the recommended answer to the app", () => {
    const choices = { options: ["Yes (recommended)", "No"], recommended: 0 };
    expect(read({ text: "a", choices })).toHaveProperty("result.entries.0.choices", {
      options: ["Yes", "No"],
      recommended: 0,
    });
  });

  it("takes an empty list of choices as no question", () => {
    expect(read({ text: "a", choices: { options: [] } })).toEqual({
      result: { entries: [{ ...product, text: "a" }] },
    });
  });
});

describe("a persona's turn in a thread", () => {
  const EVENTS = chatEvents(
    didi(),
    said("product", 1),
    asked("developer", "product", 1),
  );
  const HEARD = [
    ...EVENTS,
    ...chatEvents(didi(), didi(), didi(), said("developer", 3)).slice(3),
  ];
  const read = (form: unknown, over: Partial<ThreadContext> = {}) =>
    readThreadForm(JSON.stringify(form), {
      events: HEARD,
      plan: NO_PLAN,
      turn: { speaker: "product", last: false },
      canWaitFor: new Set(["w1", "w2"]),
      ...over,
    });
  const developer = {
    events: EVENTS,
    turn: { speaker: "developer", last: false },
  } as const;

  it("adds a message and changes no plan", () => {
    expect(read({ text: "For whom?" })).toEqual({
      result: {
        entries: [{ kind: "persona", persona: "product", text: "For whom?", seen: 4 }],
      },
    });
  });

  it("does not leave a thread with nothing that comes next", () => {
    const words = { text: "I will ask the Developer." };
    const problem = expect.stringContaining("nothing comes next") as string;
    expect(read(words)).toEqual({ problem });
    expect(read({ ...words, plan: DRAFT })).toEqual({ problem });
    expect(read(words, { events: chatEvents(didi()) })).toEqual({ problem });
    // The last turn cannot ask anyone, and an answer to Didi may be only that.
    expect(read(words, { turn: { speaker: "product", last: true } })).toHaveProperty(
      "result",
    );
    const answering = chatEvents(
      didi(),
      said("product", 1, "For whom?"),
      didi("Later"),
    );
    expect(read(words, { events: answering })).toHaveProperty("result");
  });

  it("asks another persona with a reason", () => {
    const form = {
      text: "One moment.",
      ask: { persona: "quality", reason: "Is it safe?" },
    };
    expect(read(form)).toMatchObject({
      result: {
        entries: [
          { kind: "persona" },
          {
            kind: "asked",
            persona: "quality",
            by: "product",
            reason: "Is it safe?",
            seen: 4,
          },
        ],
      },
    });
  });

  it("names the work a plan waits for, each once, and leaves none out", () => {
    const planned = (waitsOn?: string[]) =>
      read({ text: "Is it right?", plan: { ...DRAFT, waitsOn } });
    expect(planned(["w1", "w2", "w1"])).toMatchObject({
      result: { plan: { draft: { waitsOn: ["w1", "w2"] } } },
    });
    // So the hash of a plan that waits for nothing is what it was before.
    expect(planned([])).toMatchObject({ result: { plan: { draft: DRAFT } } });
    expect(JSON.stringify(planned([]))).not.toContain("waitsOn");
    expect(planned(["w1", "w3"])).toEqual({
      problem: expect.stringContaining("plan.waitsOn names an id") as string,
    });
  });

  it("adds to what is settled under the persona's name, and takes points back", () => {
    const plan: ChatPlan = {
      ...NO_PLAN,
      settled: [
        { persona: "product", text: "Only my notes" },
        { persona: "product", text: "On the phone" },
      ],
    };
    const form = { text: "Fine.", settled: ["Offline too"], noLongerSettled: [1] };
    expect(read(form, { ...developer, plan })).toMatchObject({
      result: {
        plan: {
          settled: [
            { persona: "product", text: "On the phone" },
            { persona: "developer", text: "Offline too" },
          ],
          ready: false,
        },
      },
    });
  });

  it("settles a point once, also when a model repeats the list with its numbers", () => {
    const plan: ChatPlan = {
      ...NO_PLAN,
      settled: [{ persona: "product", text: "On the phone" }],
    };
    const form = { text: "For whom?", settled: ["1. On the phone", "2. Offline too"] };
    expect(read(form, { plan })).toHaveProperty("result.plan.settled", [
      { persona: "product", text: "On the phone" },
      { persona: "product", text: "Offline too" },
    ]);
  });

  it("writes the plan, and marks it ready once the Developer was heard", () => {
    expect(read({ text: "Done.", plan: DRAFT, ready: true })).toMatchObject({
      result: { plan: { draft: DRAFT, ready: true } },
    });
    expect(
      read({ text: "Done.", plan: DRAFT, ready: true }, { events: EVENTS }),
    ).toHaveProperty("problem", expect.stringContaining("Developer"));
  });

  it("is no longer ready once something changes, and stays ready while nothing does", () => {
    const plan: ChatPlan = { settled: [], draft: DRAFT, ready: true };
    expect(read({ text: "Yes.", ready: true }, { plan })).not.toHaveProperty(
      "result.plan",
    );
    expect(read({ text: "Wait?" }, { plan })).toHaveProperty(
      "result.plan.ready",
      false,
    );
    const byDeveloper = { ...developer, plan };
    expect(read({ text: "Fine." }, byDeveloper)).not.toHaveProperty("result.plan");
    expect(read({ text: "Fine.", settled: ["Offline"] }, byDeveloper)).toHaveProperty(
      "result.plan.ready",
      false,
    );
  });

  const QUESTION = { options: ["A", "B"] };
  it.each([
    [
      "the Developer writes the plan",
      { text: "a", plan: DRAFT },
      developer,
      "only Product",
    ],
    [
      "the Developer says it is ready",
      { text: "a", ready: true },
      developer,
      "only Product",
    ],
    [
      "it asks itself",
      { text: "a", ask: { persona: "product", reason: "b" } },
      {},
      "ask.persona is you",
    ],
    [
      "it asks a persona and Didi at once",
      { text: "a", choices: QUESTION, ask: { persona: "quality", reason: "b" } },
      {},
      "only one",
    ],
    [
      "it asks a persona in the last turn",
      { text: "a", ask: { persona: "quality", reason: "b" } },
      { turn: { speaker: "product", last: true } },
      "Didi has to write",
    ],
    [
      "a question still waits",
      { text: "a", choices: QUESTION },
      { events: chatEvents(didi(), { ...said("product", 1), choices: QUESTION }) },
      "second question",
    ],
    [
      "the plan is ready and it still asks",
      { text: "a", plan: DRAFT, ready: true, choices: QUESTION },
      {},
      "still asked",
    ],
    [
      "it takes back a point that is not there",
      { text: "a", noLongerSettled: [1] },
      {},
      "not in",
    ],
    [
      "it settles too much at once",
      { text: "a", settled: Array(FORM_LIMITS.newlySettled + 1).fill("b") },
      {},
      "settled has more",
    ],
  ] as const)("is refused when %s", (_what, form, over, problem) => {
    expect(read(form, over as Partial<ThreadContext>)).toHaveProperty(
      "problem",
      expect.stringContaining(problem),
    );
  });
});

// What a request's card in Foreman's app says (ADR 0133): who asks, one question, why it waits for
// Didi, what the team suggests, and what each button does. A button promises only what the runner
// does with that answer, so a request offers its own buttons and not Approve and Reject for all.
// The text is fixed for each subject; what the records add is shown as data, never followed. Pure.
import { requestOptions, type ApprovalChoice } from "./approvals.ts";
import { CANCEL_REQUEST_PREFIX, STILL_NEEDED_PREFIX } from "./cancel.ts";
import { REVERSAL_PREFIX } from "./council.ts";
import { readForDidi, type ForDidi } from "./for-didi.ts";
import { escalationTopic } from "./guards/escalation.ts";
import { HOLD_RELEASE_PREFIX } from "./hold-release.ts";
import { privilegedPathTopic } from "./merge.ts";
import type { PersonaId } from "./personas.ts";
import { COUNCIL_PLAN_PREFIX, PLAN_APPROVAL_PREFIX } from "./plans.ts";
import { scannerGoneTopic } from "./scan-ideas.ts";
import type { GateRequest, Json } from "./store.ts";
import { needsDidiTopic } from "./triage.ts";

/** An answer from the app: one of the approval form's, or `stop`, which ends the work (D-620). */
export type AppChoice = ApprovalChoice | "stop";

/** One button of the card. */
export interface AppCardChoice {
  label: string;
  /** What happens after it, in one line. */
  effect: string;
  /** What the app sends back for it. */
  choice: AppChoice;
  options: string[];
  /** What the field for Didi's words asks. */
  hint: string;
  /** What is sent when Didi adds no words. Null when Didi has to write some. */
  defaultWords: string | null;
}

export interface AppRequestCard {
  /** Who asks: the team when it decided as a group. */
  from: "team" | PersonaId;
  question: string;
  why: string;
  suggestion: string | null;
  /** The buttons, or none when Didi answers it in Windmill. */
  choices: AppCardChoice[];
  /** The title of what folds away. */
  readTitle: string;
}

export type AskedRequest = Pick<GateRequest, "kind" | "payload" | "topicKey">;

/** The team as a group is called the Council in the records. Didi reads "the team" (D-619). */
export function inTeamWords(text: string): string {
  return text
    .replace(/\bThe Council\b/g, "The team")
    .replace(/\bthe Council\b/g, "the team")
    .replace(/\bCouncil\b/g, "team");
}

/** The most a reason from the records may take of the card's one line. */
const MAX_WHY_CHARS = 220;

type Payload = Record<string, Json>;

export const payloadOf = ({ payload }: Pick<GateRequest, "payload">): Payload =>
  payload !== null && typeof payload === "object" && !Array.isArray(payload)
    ? payload
    : {};

const textOf = (value: Json | undefined): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const NOTE_HINT = "Add a note, if you like";

const choice = (
  label: string,
  effect: string,
  sent: AppChoice,
  over: Partial<AppCardChoice> = {},
): AppCardChoice => ({
  label,
  effect,
  choice: sent,
  options: [],
  hint: NOTE_HINT,
  defaultWords: `${label}.`,
  ...over,
});

const STOP = choice(
  "Stop this work",
  "Nobody works on it anymore, or on steps that wait for it. This can't be undone.",
  "stop",
  { hint: "Say why, if you like" },
);
const DROP = choice(
  "Drop the idea",
  "Nothing gets built. This can't be undone.",
  "stop",
  { hint: "Say why, if you like" },
);

type CardText = Pick<AppRequestCard, "question" | "why" | "choices"> &
  Partial<Pick<AppRequestCard, "from" | "readTitle" | "suggestion">>;

/** Why the team wants Didi's word on its plan, when it said so shortly. */
function planWhy({ needsDidi }: Payload): string {
  const reason =
    needsDidi !== null && typeof needsDidi === "object" && !Array.isArray(needsDidi)
      ? textOf(needsDidi?.reason)
      : null;
  return reason !== null && reason.length <= MAX_WHY_CHARS
    ? inTeamWords(reason)
    : "The team wrote a plan. Work starts only with your yes.";
}

/** Stuck work with the team's own question: its suggestion is the first button. */
function askedByTeam({ question, why, suggestion, stop }: ForDidi): CardText {
  const said = inTeamWords(suggestion);
  const ownAnswer = choice(
    stop ? "Go on" : "Do something else",
    "The team goes on with your answer.",
    "approve",
    { hint: "What should they do?", defaultWords: null },
  );
  return {
    question: inTeamWords(question),
    why: inTeamWords(why),
    suggestion: said,
    choices: stop
      ? [STOP, ownAnswer]
      : [
          choice("Do that", "The team goes on as it suggests.", "approve", {
            defaultWords: `Do what the team suggests: ${said}`,
          }),
          ownAnswer,
          STOP,
        ],
  };
}

function escalated(payload: Payload): CardText {
  const asked = readForDidi(payload.forDidi);
  if (asked !== null) return askedByTeam(asked);
  const provider = textOf(payload.provider);
  if (textOf(payload.refusedRunId) !== null)
    return {
      question: "Is the key working again?",
      why: `${provider ?? "The model provider"} refused the team's key, so this work can't go on.`,
      choices: [
        choice(
          "Run it again",
          "The team picks the work up where it stopped.",
          "approve",
        ),
        STOP,
      ],
      readTitle: "What happened",
    };
  return {
    question: "Stop this work, or try again?",
    why: "The team got stuck on this and can't settle it alone.",
    choices: [
      choice(
        "Try again",
        "The team starts another try and follows your advice.",
        "approve",
        { hint: "What should they do differently?", defaultWords: null },
      ),
      STOP,
    ],
  };
}

const KEEP_WORK = "The work goes on as planned.";

/** What the runner asks about, by how the request's topic starts. */
const BY_TOPIC: readonly (readonly [prefix: string, (payload: Payload) => CardText])[] =
  [
    [escalationTopic(""), escalated],
    [
      REVERSAL_PREFIX,
      () => ({
        question: "What should happen to the work built on the old decision?",
        why: "A decision was reversed, and the team can't tell if that work still stands.",
        choices: [
          choice(
            "Tell the team",
            "The team decides again with your answer.",
            "approve",
            {
              hint: "What should they keep, and what should they redo?",
              defaultWords: null,
            },
          ),
        ],
      }),
    ],
    [
      STILL_NEEDED_PREFIX,
      () => ({
        question: "Is this work still needed?",
        why: "Other work may already cover it, and the team can't tell.",
        choices: [choice("Keep it", KEEP_WORK, "approve"), STOP],
      }),
    ],
    [
      scannerGoneTopic(""),
      () => ({
        question: "Is this work still needed?",
        why: "The problem behind it is gone, and the team can't tell if the work still helps.",
        choices: [choice("Keep it", KEEP_WORK, "approve"), STOP],
      }),
    ],
    [
      COUNCIL_PLAN_PREFIX,
      () => ({
        question: "Should this idea stay?",
        why: "The team could not write a usable plan for it.",
        choices: [
          choice("Keep the idea", "It waits until you plan it in a chat.", "approve"),
          DROP,
        ],
        readTitle: "What happened",
      }),
    ],
    [
      PLAN_APPROVAL_PREFIX,
      (payload) => ({
        question: "Shall we build this?",
        why: planWhy(payload),
        choices: [
          choice("Build it", "The team splits it into steps and starts.", "approve"),
          choice(
            "Change the plan",
            "The team rewrites it with your words, then asks again.",
            "changes_requested",
            { hint: "What should change?", defaultWords: null },
          ),
          DROP,
        ],
        readTitle: "Read the plan",
      }),
    ],
    [
      HOLD_RELEASE_PREFIX,
      () => ({
        question: "Can this start now?",
        why: "The plan holds it back until you say so.",
        choices: [
          choice(
            "Start it",
            "The team starts once nothing else is in its way.",
            "approve",
          ),
          STOP,
        ],
        readTitle: "About the work",
      }),
    ],
    [
      CANCEL_REQUEST_PREFIX,
      () => ({
        question: "Should the team stop this work?",
        why: "The team thinks it is no longer needed.",
        choices: [
          choice(
            "Stop this work",
            "Nobody works on it anymore. This can't be undone.",
            "approve",
          ),
          choice("Keep it", KEEP_WORK, "reject"),
        ],
      }),
    ],
    [
      needsDidiTopic(""),
      () => ({
        question: "Can the team go ahead with this?",
        why: "The plan leaves this step for you to decide.",
        choices: [
          choice(
            "Go ahead",
            "The team starts once nothing else is in its way.",
            "approve",
          ),
          STOP,
        ],
        readTitle: "About the work",
      }),
    ],
    [
      privilegedPathTopic(""),
      () => ({
        question: "Can this change go in?",
        why: "It touches protected files, which nobody may change without you.",
        choices: [
          choice("Merge it", "It becomes part of the project now.", "approve"),
          STOP,
        ],
        readTitle: "The protected files",
      }),
    ],
  ];

function designPick(options: string[]): CardText {
  return {
    from: "designer",
    question: "Which design should the team build?",
    why: "The look of a new screen is yours to pick.",
    choices: [
      ...options.map((name) =>
        choice(name, "The team finishes this design and builds it.", "approve", {
          options: [name],
        }),
      ),
      choice(
        "Ask for changes",
        "The designer draws again with your words.",
        "changes_requested",
        { hint: "What should change?", defaultWords: null },
      ),
    ],
  };
}

/** A request with no text of its own: its recorded question, and the form's plain answers. */
const plain = (question: string): CardText => ({
  question,
  why: "The team needs your answer to go on.",
  choices: [
    choice("Yes", "The team goes on with your answer.", "approve", {
      hint: "Say what you decided",
      defaultWords: null,
    }),
    choice("No", "The team gets your answer.", "reject", {
      hint: "Say why",
      defaultWords: null,
    }),
  ],
});

/** The card of a request. `asked` is its question when the subject has no text of its own. */
export function appRequestCard(
  request: AskedRequest,
  asked: string,
  answeredInApp: boolean,
): AppRequestCard {
  const payload = payloadOf(request);
  const byTopic = BY_TOPIC.find(([prefix]) => request.topicKey.startsWith(prefix))?.[1];
  const text =
    request.kind === "visual_approval"
      ? designPick(requestOptions(request))
      : (byTopic?.(payload) ?? plain(asked));
  // Of a request the app cannot answer, only the recorded question is sure to fit.
  const shown = answeredInApp ? text : { ...plain(asked), choices: [] };
  return {
    from: "team",
    readTitle: "What the team wrote",
    suggestion: null,
    ...shown,
  };
}

// Didi's answers to open requests from Foreman's app (ADR 0131): which requests the app may answer,
// what it shows of one, and how an answer is read. The rules an answer must keep are the approval
// page's own (./approvals.ts). Pure.
import {
  approvalAnswerProblem,
  approveNeedsWords,
  requestOptions,
} from "./approvals.ts";
import {
  appRequestCard,
  payloadOf,
  type AppChoice,
  type AppRequestCard,
  type AskedRequest,
} from "./app-request-card.ts";
import { storableText } from "./storable-text.ts";
import type { GateKind, Json } from "./store.ts";
import { inTeamWords } from "./team-words.ts";

/**
 * The kinds the app answers (D-611). The others spend money, widen access, delete data, change an
 * address, send a message, change the team's rules or release to production. They stay on Windmill
 * until the app asks for a passkey at the tap.
 */
const IN_APP: Readonly<Record<GateKind, boolean>> = {
  scope: true,
  escalation: true,
  council_question: true,
  visual_approval: true,
  privileged_path: true,
  playbook_rule: false,
  new_credentials: false,
  drop_data: false,
  dns: false,
  pii_access: false,
  spend: false,
  send_message: false,
  production_deploy: false,
};

export const isAnsweredInApp = (kind: GateKind): boolean => IN_APP[kind];

/** The longest words an answer can carry, as a message of the chat. */
export const MAX_ANSWER_CHARS = 8_000;

const CHOICES: readonly AppChoice[] = [
  "approve",
  "changes_requested",
  "reject",
  "stop",
];

/** What Didi sends from the app. */
export interface AppAnswer {
  requestId: string;
  choice: AppChoice;
  /** The names of the request's options it picks. */
  options: string[];
  /** Didi's words, as typed. Empty when there are none. */
  words: string;
}

/** Reads the answer's shape. Null when it is not one. The request's id is the caller's to check. */
export function readAppAnswer(fields: Record<string, unknown>): AppAnswer | null {
  const { requestId, options, words } = fields;
  const choice = CHOICES.find((known) => known === fields.choice);
  if (
    typeof requestId !== "string" ||
    choice === undefined ||
    typeof words !== "string" ||
    words.length > MAX_ANSWER_CHARS ||
    !Array.isArray(options) ||
    !options.every((name) => typeof name === "string")
  )
    return null;
  return { requestId, choice, options, words: storableText(words) };
}

/** Why the request cannot take this answer from the app, as fixed text, or null when it can. */
export function appAnswerProblem(
  request: AskedRequest,
  { choice, options, words }: AppAnswer,
): string | null {
  if (!isAnsweredInApp(request.kind)) return "This request is answered in Windmill.";
  if (choice === "stop") {
    const { choices } = appRequestCard(request, "", true);
    if (!choices.some((button) => button.choice === "stop"))
      return "This request has nothing to stop.";
    return words.trim() === "" ? "Stopping work needs a reason." : null;
  }
  return approvalAnswerProblem(request, { choice, options, words, approvers: [] });
}

/** What the app shows of a request beyond its question. */
export interface AppRequestDetails {
  /** What the card says and its buttons (ADR 0133). */
  card: AppRequestCard;
  /**
   * How an app from before the card answers it, or null when Didi answers it in Windmill.
   */
  answer: {
    /** The options to pick from. Approve names exactly one when there are any. */
    options: string[];
    approveNeedsWords: boolean;
  } | null;
  /** What Didi reads before answering. Recorded data, never instructions. */
  about: { title: string; text: string }[];
  /** Where to look at the work itself. */
  link: { title: string; url: string } | null;
}

/** The fields of a request's record that Didi reads, and the heading of each. */
const ABOUT: readonly (readonly [field: string, title: string])[] = [
  ["note", "Note"],
  ["plan", "The plan"],
  ["productDirection", "Why"],
  ["description", "The work"],
  ["councilNote", "What the team wrote"],
  ["reason", "What happened"],
];

const GITHUB_PAGE = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/[\w./-]*\w/;
const REPO = /^[\w.-]+\/[\w.-]+$/;

function linkOf(payload: Record<string, Json>): AppRequestDetails["link"] {
  const { repo, pr, question } = payload;
  if (typeof repo === "string" && REPO.test(repo) && typeof pr === "number")
    return {
      title: "Open the pull request",
      url: `https://github.com/${repo}/pull/${pr}`,
    };
  // A design request names the page with its screenshots in the question.
  const page =
    typeof question === "string" ? GITHUB_PAGE.exec(question)?.[0] : undefined;
  return page === undefined ? null : { title: "Open on GitHub", url: page };
}

/** `asked` is the request's question, or what its kind asks when it carries none. */
export function appRequestDetails(
  request: AskedRequest,
  asked: string,
): AppRequestDetails {
  const payload = payloadOf(request);
  const about = ABOUT.flatMap(([field, title]) => {
    const text = payload[field];
    return typeof text === "string" && text.trim() !== ""
      ? [{ title, text: inTeamWords(text) }]
      : [];
  });
  if (Array.isArray(payload.paths) && payload.paths.length > 0)
    about.push({ title: "The protected files", text: payload.paths.join("\n") });
  const inApp = isAnsweredInApp(request.kind);
  return {
    card: appRequestCard(request, asked, inApp),
    answer: inApp
      ? {
          options: requestOptions(request),
          approveNeedsWords: approveNeedsWords(request.kind),
        }
      : null,
    about,
    link: linkOf(payload),
  };
}

/** The answers the runner has not taken yet: those whose request is still open. */
export interface AppAnswers {
  /** The oldest answer first. */
  waiting(): Promise<AppAnswer[]>;
}

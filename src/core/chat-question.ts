// What one turn of a conversation asks a model, and how its answer is read (ADR 0128). Pure. The
// app's service asks Didi's chat with it, and the weekly model test asks its chat cases with it
// (ADR 0141), so the test measures the text and the checks real turns get.
import type { ChatRecord } from "./app-chats.ts";
import type { AppWorkspace } from "./app-workspace.ts";
import {
  BUILT_FORM,
  MAIN_FORM,
  readBuiltForm,
  readMainForm,
  readThreadForm,
  THREAD_FORM,
  type FormReading,
} from "./chat-forms.ts";
import {
  chatTranscript,
  MAIN_CHAT_EVENTS,
  mainTurn,
  MAX_THREAD_CHARS,
  threadTurn,
} from "./chat-text.ts";
import { chatTeam, type NextTurn } from "./chat.ts";
import type { OutputSchema } from "./output-schema.ts";
import { canWaitFor } from "./plan-waits.ts";
import { proposalLines } from "./project-proposals.ts";

/** What a turn reads of the projects. */
export type ChatWorkspace = Pick<
  AppWorkspace,
  "today" | "projects" | "works" | "costs" | "settings"
>;

export interface TurnQuestion {
  /** The same for every turn of a kind of conversation. */
  instructions: string;
  /** What the project's records say, for a thread. */
  records?: string;
  conversation: string;
  /** How things stand and who speaks now. */
  turn: string;
  form: OutputSchema;
  read(answer: string): FormReading;
}

export interface ChatQuestionInput {
  chat: Pick<
    ChatRecord,
    "id" | "projectId" | "title" | "events" | "plan" | "build" | "projectTaps"
  >;
  turn: NextTurn;
  instructions: { main: string; thread: string };
  workspace: ChatWorkspace;
  /** What the project's records say (./project-records.ts). Only a thread reads it. */
  records: string;
}

function mainQuestion(input: ChatQuestionInput): TurnQuestion {
  const { chat, workspace, instructions } = input;
  const events = chat.events.slice(-MAIN_CHAT_EVENTS);
  return {
    instructions: instructions.main,
    conversation: chatTranscript(events),
    turn: mainTurn(workspace, proposalLines(events, chat.projectTaps), events),
    form: MAIN_FORM,
    read: (answer) =>
      readMainForm(answer, {
        events,
        projectIds: new Set(
          workspace.projects
            .filter(({ archivedAt }) => archivedAt === null)
            .map(({ id }) => id),
        ),
        projectSlugs: new Set(
          workspace.projects.map(({ repository }) => repository.split("/")[1] ?? ""),
        ),
        workIds: new Set(workspace.works.map(({ id }) => id)),
      }),
  };
}

/** Whether a thread has grown past what a call takes. */
export const isThreadTooLong = ({
  projectId,
  events,
}: Pick<ChatRecord, "projectId" | "events">): boolean =>
  projectId !== null && chatTranscript(events).length > MAX_THREAD_CHARS;

/** The question of a conversation's next turn. Throws when the thread's project is gone. */
export function chatQuestion(input: ChatQuestionInput): TurnQuestion {
  const { chat, turn, instructions, workspace, records } = input;
  const { id, events, plan, title, projectId, build } = chat;
  if (projectId === null) return mainQuestion(input);
  const { projects, works } = workspace;
  const project = projects.find(({ id }) => id === projectId);
  if (project === undefined) throw new Error("the thread's project is gone");
  const isBuilt = build !== null;
  const read = isBuilt ? readBuiltForm : readThreadForm;
  return {
    instructions: instructions.thread,
    records,
    conversation: chatTranscript(events),
    turn: threadTurn({
      project,
      title,
      plan,
      team: chatTeam(events),
      turn,
      isBuilt,
      others: works.filter((work) => work.projectId === projectId && work.id !== id),
      elsewhere: works.flatMap((work) => {
        const other = projects.find(({ id }) => id === work.projectId);
        return other === undefined || other.id === projectId
          ? []
          : [{ ...work, projectName: other.name }];
      }),
    }),
    form: isBuilt ? BUILT_FORM : THREAD_FORM,
    read: (answer) =>
      read(answer, {
        events,
        plan,
        turn,
        canWaitFor: new Set(canWaitFor(works, id).map((work) => work.id)),
      }),
  };
}

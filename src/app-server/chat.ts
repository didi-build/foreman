// The chat itself (ADR 0128, D-591): stores what Didi writes, then works each conversation one turn
// at a time until it waits for Didi again. Conversations do not wait for each other. What has to
// happen next always follows from what is stored, so a restart loses nothing. The rules are the
// core's (src/core/chat.ts).
import { randomUUID } from "node:crypto";

import type { ChatInstructions } from "../adapters/contracts-file/chat.ts";
import type {
  BuildTap,
  ChatStore,
  ChatTurn,
} from "../adapters/store-postgres/chat-store.ts";
import { startErrorFields } from "../adapters/windmill/client.ts";
import type { ChatRecord } from "../core/app-chats.ts";
import type { AppWorkspace } from "../core/app-workspace.ts";
import {
  BUILT_FORM,
  MAIN_FORM,
  readBuiltForm,
  readMainForm,
  readThreadForm,
  THREAD_FORM,
  type FormReading,
  type TurnResult,
} from "../core/chat-forms.ts";
import {
  chatTranscript,
  MAIN_CHAT_EVENTS,
  mainTurn,
  MAX_THREAD_CHARS,
  threadTurn,
} from "../core/chat-text.ts";
import {
  chatTeam,
  nextTurn,
  type ChatEntry,
  type ChatFailure,
  type NextTurn,
} from "../core/chat.ts";
import { canWaitFor } from "../core/plan-waits.ts";
import { projectRecords } from "../core/project-records.ts";
import { proposalLines } from "../core/project-proposals.ts";
import type { Logger } from "../service-kit/logger.ts";
import type { AskModel, ChatQuestion } from "./chat-model.ts";
import { createProjectFollower } from "./project-follower.ts";

/** How long a conversation rests after an error of the service's own, such as a lost database. */
const REST_MS = 30_000;

export interface ChatOptions {
  store: ChatStore;
  askModel: AskModel;
  instructions: ChatInstructions;
  /** What the app shows now, which is what the main chat may know of the projects. */
  readWorkspace(): Promise<AppWorkspace>;
  /** Tells the runner that a tap on "Build it" or an answer waits. */
  startBuilds(): Promise<void>;
  now: () => Date;
  /** Lets time pass while a new project is made. */
  wait?: (ms: number) => Promise<void>;
  logger: Logger;
}

export interface Chat {
  /** Picks up every conversation that still has to be answered. */
  resume(): Promise<void>;
  say(chatId: string, id: string, text: string): Promise<boolean>;
  tryAgain(chatId: string, id: string): Promise<boolean>;
  /** Keeps Didi's tap on "Build it", then tells the runner. */
  build(chatId: string, planVersion: number, hash: string): Promise<BuildTap>;
  /** Starts a kept build without what it waits for, then tells the runner. False for no such build. */
  startAnyway(chatId: string): Promise<boolean>;
  /** Keeps Didi's tap on "Create project", then tells the runner (ADR 0139). */
  createProject(messageId: string): Promise<BuildTap>;
  /** Shows what Didi changed outside the chat at once, and tells the runner to take what waits. */
  startWaiting(): Promise<void>;
  /** Ends when a conversation changed, after `ms`, or when `signal` is given up. */
  changed(ms: number, signal: AbortSignal): Promise<void>;
  /** Ends when no conversation is being worked. */
  settled(): Promise<void>;
  stop(): void;
}

const waitUnref = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms).unref());

type Question = Omit<ChatQuestion, "chatId" | "speaker" | "problemOf"> & {
  read(answer: string): FormReading;
};

export function createChat(options: ChatOptions): Chat {
  const { store, askModel, instructions, readWorkspace, startBuilds, now, logger } =
    options;
  const working = new Map<string, Promise<void>>();
  /** Conversations with something new since their worker last looked. */
  const stirred = new Set<string>();
  const waiting = new Set<() => void>();
  let stopped = false;

  /** The tap is stored, so a start that fails only makes it wait for the reconcile pass. */
  const startWaiting = (about: { chatId?: string }): Promise<void> =>
    startBuilds().then(
      () => logger.info("the runner was told", about),
      (error: unknown) =>
        logger.warn("a tap waits for the next pass", {
          ...about,
          ...startErrorFields(error),
        }),
    );

  function announce(): void {
    for (const wake of [...waiting]) wake();
  }

  async function questionFor(
    chat: ChatRecord,
    turn: NextTurn,
  ): Promise<Question | { failure: ChatFailure }> {
    if (chat.projectId === null) {
      const workspace = await readWorkspace();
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
              workspace.projects.map(
                ({ repository }) => repository.split("/")[1] ?? "",
              ),
            ),
            workIds: new Set(workspace.works.map(({ id }) => id)),
          }),
      };
    }
    const { id, events, plan, title, projectId, build } = chat;
    const isBuilt = build !== null;
    const read = isBuilt ? readBuiltForm : readThreadForm;
    const conversation = chatTranscript(events);
    if (conversation.length > MAX_THREAD_CHARS) return { failure: "too_long" };
    const { projects, works } = await readWorkspace();
    const project = projects.find(({ id }) => id === projectId);
    if (project === undefined) throw new Error("the thread's project is gone");
    return {
      instructions: instructions.thread,
      records: projectRecords(await store.readProjectRecords(projectId)),
      conversation,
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

  /** What a turn stores. A new thread gets its id and its card here. */
  function storedTurn(chat: ChatRecord, result: TurnResult): Omit<ChatTurn, "call"> {
    const { plan, openThread } = result;
    const entries = [...result.entries];
    if (openThread === undefined)
      return {
        entries,
        ...(plan ? { plan: { version: chat.planVersion + 1, content: plan } } : {}),
      };
    const thread = { id: randomUUID(), ...openThread };
    const card = { kind: "work", workId: thread.id } as const;
    const [first] = entries;
    if (first?.kind === "persona" && first.card === undefined)
      entries[0] = { ...first, card };
    else if (first?.kind === "persona")
      entries.push({
        kind: "persona",
        persona: "product",
        text: "",
        card,
        seen: first.seen,
      });
    return { entries, thread };
  }

  /** Takes the conversation's next turn. False when it waits for Didi. */
  async function takeTurn(chatId: string): Promise<boolean> {
    const chat = await store.readChat(chatId);
    const turn = chat === null ? null : nextTurn(chat.events);
    if (chat === null || turn === null) return false;
    const fail = (failure: ChatFailure): ChatEntry[] => [
      { kind: "failed", failure, seen: chat.events.at(-1)?.seq ?? 0 },
    ];

    const question = await questionFor(chat, turn);
    if ("failure" in question) {
      await store.addTurn(
        chatId,
        { entries: fail(question.failure), call: null },
        now(),
      );
      return true;
    }
    const { read, ...asked } = question;
    const reply = await askModel({
      ...asked,
      chatId,
      speaker: turn.speaker,
      problemOf: (answer) => {
        const reading = read(answer);
        return "problem" in reading ? reading.problem : null;
      },
    });
    const reading = "answer" in reply ? read(reply.answer) : null;
    const stored =
      reading !== null && "result" in reading
        ? storedTurn(chat, reading.result)
        : { entries: fail("failure" in reply ? reply.failure : "unusable") };
    await store.addTurn(chatId, { ...stored, call: reply.call }, now());
    logger.info("chat turn", {
      chatId,
      speaker: turn.speaker,
      costUsd: reply.call?.costUsd ?? 0,
    });
    if ("thread" in stored && stored.thread) work(stored.thread.id);
    return true;
  }

  async function workThrough(chatId: string): Promise<void> {
    try {
      do {
        stirred.delete(chatId);
        while (!stopped && (await takeTurn(chatId))) announce();
      } while (!stopped && stirred.has(chatId));
    } catch (error) {
      logger.error("a conversation could not be worked", {
        chatId,
        errorType: error instanceof Error ? error.name : typeof error,
      });
      setTimeout(() => work(chatId), REST_MS).unref();
    } finally {
      working.delete(chatId);
    }
  }

  function work(chatId: string): void {
    if (stopped) return;
    stirred.add(chatId);
    if (!working.has(chatId)) working.set(chatId, workThrough(chatId));
  }

  async function add(
    chatId: string,
    entry: Parameters<ChatStore["addFromDidi"]>[1],
  ): Promise<boolean> {
    const added = await store.addFromDidi(chatId, entry, now());
    if (added === "unknown") return false;
    announce();
    work(chatId);
    return true;
  }

  const projects = createProjectFollower({
    store,
    startRunner: () => startWaiting({}),
    onThread(threadId) {
      announce();
      work(threadId);
    },
    now,
    wait: options.wait ?? waitUnref,
    logger,
  });

  return {
    async resume() {
      projects.follow();
      for (const id of await store.listChatIds()) work(id);
    },
    say: (chatId, id, text) => add(chatId, { kind: "didi", id, text }),
    tryAgain: (chatId, id) => add(chatId, { kind: "retry", id }),
    async build(chatId, planVersion, hash) {
      const tap = await store.addBuild(chatId, { planVersion, hash }, now());
      if (tap === "added") announce();
      // Also after a repeat, since Didi may tap again because nothing started.
      if (tap === "added" || tap === "repeated") await startWaiting({ chatId });
      return tap;
    },
    async startAnyway(chatId) {
      const start = await store.addEarlyStart(chatId, now());
      if (start === "unknown") return false;
      if (start === "added") announce();
      await startWaiting({ chatId });
      return true;
    },
    async createProject(messageId) {
      const tap = await store.addProjectTap(messageId, now());
      if (tap === "added") announce();
      // Also after a repeat, since Didi may tap again because nothing started.
      if (tap === "added" || tap === "repeated") {
        projects.follow();
        await startWaiting({});
      }
      return tap;
    },
    startWaiting() {
      announce();
      projects.follow();
      return startWaiting({});
    },
    changed: (ms, signal) =>
      new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          waiting.delete(done);
          signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, ms);
        waiting.add(done);
        signal.addEventListener("abort", done);
        if (signal.aborted || stopped) done();
      }),
    async settled() {
      while (working.size > 0) await Promise.all(working.values());
    },
    stop() {
      stopped = true;
      projects.stop();
      announce();
    },
  };
}

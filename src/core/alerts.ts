// Push alerts for Didi's questions (ADR 0124, D-570, build plan M4.3). Didi reads Foreman's
// questions on the daily check page (D-319), which they open only now and then, so an escalation
// could wait a day or more unseen. Each reconcile pass in live mode now sends one alert when any
// blocking question for Didi has opened since the last alert, then marks each one it named
// (`gate_requests.last_notified_at`), so a question alerts once.
//
// What an alert carries: how many new blocking questions there are, how many are open in all, the
// kind and id of each new one (the id is what the Answer a request form asks for, D-501), and a
// link to that form. Never an item's title, a question's text, Didi's words or a secret: the
// alert goes through a push service Foreman does not run (ADR 0124).
//
// Alerts never block progress (M4.3): a send that fails marks nothing and is reported, and the
// next pass tries again. The kill switch sends nothing (the caller does not call it). Plain logic
// over an injected store, clock and notifier port (D-162); the port's adapter is in
// src/adapters/notify/.
import { readSetAsides } from "./closures.ts";
import type { Clock } from "./library.ts";
import type { GateRequest, Store } from "./store.ts";

/** One push alert, as the notifier port sends it. */
export interface Alert {
  title: string;
  message: string;
  /** Where tapping the alert goes, or null for nowhere. */
  click: string | null;
  priority: "default" | "high";
}

/** The port a push service sits behind. It throws when the alert was not accepted. */
export interface Notifier {
  send(alert: Alert): Promise<void>;
}

/** The alerts that list each new question; more are counted, not listed. */
export const MAX_LISTED_QUESTIONS = 5;

export type QuestionAlertStep =
  | { outcome: "nothing_new"; open: number }
  | { outcome: "sent"; alerted: string[]; open: number }
  /** The send failed: nothing is marked, and the next pass sends again. */
  | { outcome: "not_sent"; pending: number; open: number; problem: string };

/** A request that blocks work and waits for Didi. */
const isDidiBlocking = (g: GateRequest): boolean =>
  g.status === "open" && g.owner === "didi" && g.blocking;

/** The alert for the new questions, with the open count in all. Pure. */
export function questionAlert(
  fresh: readonly GateRequest[],
  open: number,
  click: string | null,
): Alert {
  const n = fresh.length;
  const listed = [...fresh]
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .slice(0, MAX_LISTED_QUESTIONS)
    .map((g) => `- ${g.kind} ${g.id}`);
  const more = n > MAX_LISTED_QUESTIONS ? [`and ${n - MAX_LISTED_QUESTIONS} more`] : [];
  const inAll = open > n ? ` ${open} wait for you in all.` : "";
  return {
    title: "Foreman needs your answer",
    message: [
      `${n} new ${n === 1 ? "question blocks" : "questions block"} work.${inAll}`,
      ...listed,
      ...more,
    ].join("\n"),
    click,
    priority: "high",
  };
}

export interface QuestionAlertsOptions {
  store: Store;
  clock: Clock;
  notifier: Notifier;
  /** The Answer a request form's page, or null when the runner does not know its address. */
  answerFormUrl: string | null;
}

export function createQuestionAlerts(options: QuestionAlertsOptions) {
  const { store, clock, notifier, answerFormUrl } = options;
  return {
    /** One pass: alert once for every blocking question for Didi not alerted yet. */
    async pass(): Promise<QuestionAlertStep> {
      const open: GateRequest[] = [];
      const setAsides = await readSetAsides(store);
      for (const project of await store.listProjects()) {
        if (setAsides.hasProject(project.id)) continue;
        for (const gate of await store.listOpenGateRequests(project.id)) {
          if (!isDidiBlocking(gate)) continue;
          const node = gate.nodeId === null ? null : await store.getNode(gate.nodeId);
          if (node === null || (await setAsides.of(node)) === null) open.push(gate);
        }
      }
      const fresh = open.filter((g) => g.lastNotifiedAt === null);
      if (fresh.length === 0) return { outcome: "nothing_new", open: open.length };
      try {
        await notifier.send(questionAlert(fresh, open.length, answerFormUrl));
      } catch (error) {
        return {
          outcome: "not_sent",
          pending: fresh.length,
          open: open.length,
          problem: error instanceof Error ? error.message : "the alert was not sent",
        };
      }
      const at = clock.now();
      const alerted: string[] = [];
      for (const g of fresh) {
        if (await store.markGateRequestNotified(g.id, at)) alerted.push(g.id);
      }
      return { outcome: "sent", alerted, open: open.length };
    },
  };
}

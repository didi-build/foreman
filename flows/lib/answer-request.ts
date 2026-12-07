// The steps of Didi's Answer a request form (D-501, ../answer-request.ts): read and check the
// form's fields, and record the answer through the approval step's own code (./approval.ts).
// Only a request Didi owns, still open, is answered. An answer that breaks one of the form's rules
// records nothing and leaves the request open, with the rule's fixed note and the request's own
// option names in the result, since a form, unlike the page, has no link one answer closes.
import { approvalAnswerProblem, requestOptions } from "../../src/core/approvals.ts";
import { UUID } from "../../src/core/plans.ts";
import { readApprovalReply, recordAnswer, type RecordedAnswer } from "./approval.ts";
import type { GateRequest } from "../../src/core/store.ts";
import type { FlowDeps } from "./compose.ts";

/** Didi's Answer a request form, a called flow (flows/windmill.yaml). */
export const ANSWER_REQUEST_FLOW_PATH = "f/foreman/answer_request";

/** The form's fields, as Didi fills them in. */
export interface AnswerRequestFields {
  /** The request's id, as the daily check names it. */
  gateRequestId: string;
  /** One of the approval page's three labels: Approve, Request changes or Reject. */
  decision: string;
  /** The option names the answer names, as the request lists them. */
  options: string[];
  /** Didi's words, kept exactly as typed. */
  feedback: string;
  /** On a visual approval, Didi's own call on the change's size, or empty (D-278). */
  smallTweak: string;
}

export type AnswerRequestResult =
  /** No request has that id. */
  | { outcome: "no_gate_request" }
  /** The request is not Didi's: the form answers only Didi's own requests. */
  | { outcome: "not_didis_request" }
  /** The form came back with no decision the page knows, or options that are not names. */
  | { outcome: "not_answered"; reason: string }
  /** The answer breaks one of the form's rules: nothing recorded, the request stays open. */
  | { outcome: "not_recorded"; problem: string; options: string[] }
  | RecordedAnswer;

/** One row of the form's request list: the request's id, and the line Didi picks it by. */
export interface OpenRequestChoice {
  value: string;
  label: string;
}

/** The most rows the list shows; the daily check still lists every request. */
export const MAX_REQUEST_CHOICES = 50;

/**
 * Didi's open requests in every project, for the form's request list (D-511): blocking first,
 * then the oldest, as the daily check orders them. Read only. A label is the project's name, the
 * request's kind, the item's title and how long it has waited; the title is recorded data, which
 * Windmill shows as plain text in the list.
 */
export async function openRequestChoices(deps: FlowDeps): Promise<OpenRequestChoice[]> {
  const now = deps.clock.now().getTime();
  const rows: { gate: GateRequest; label: string }[] = [];
  for (const project of await deps.store.listProjects()) {
    for (const gate of await deps.store.listOpenGateRequests(project.id)) {
      if (gate.owner !== "didi") continue;
      const node = gate.nodeId ? await deps.store.getNode(gate.nodeId) : null;
      const minutes = Math.max(
        0,
        Math.floor((now - gate.createdAt.getTime()) / 60_000),
      );
      const title = node ? ` on "${node.title}"` : "";
      rows.push({
        gate,
        label: `${project.name}: ${gate.kind.replace(/_/g, " ")}${title}, waiting ${waited(minutes)}`,
      });
    }
  }
  return rows
    .sort(
      (a, b) =>
        Number(b.gate.blocking) - Number(a.gate.blocking) ||
        a.gate.createdAt.getTime() - b.gate.createdAt.getTime() ||
        a.gate.id.localeCompare(b.gate.id),
    )
    .slice(0, MAX_REQUEST_CHOICES)
    .map(({ gate, label }) => ({ value: gate.id, label }));
}

/**
 * The chosen request's own option names, for the form's Options list (D-534): Windmill runs it
 * again with the request field's value each time that field changes. Read only. Empty while no
 * request is chosen, and for an id that is no request, a request that is not Didi's or no longer
 * open, or one that lists no options. Each row's value and label are the option's name, which is
 * what the answer names.
 */
export async function requestOptionChoices(
  deps: FlowDeps,
  gateRequestId: string | null | undefined,
): Promise<OpenRequestChoice[]> {
  const id = (gateRequestId ?? "").trim();
  if (!UUID.test(id)) return [];
  const gate = await deps.store.getGateRequest(id);
  if (!gate || gate.status !== "open" || gate.owner !== "didi") return [];
  return requestOptions(gate).map((name) => ({ value: name, label: name }));
}

/** "16 min", "3 h", "2 d": how long a request has waited, in its largest whole unit. */
function waited(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / (24 * 60))} d`;
}

/** Answers the request the form names, or says why not. */
export async function answerRequest(
  deps: FlowDeps,
  fields: AnswerRequestFields,
): Promise<AnswerRequestResult> {
  const id = fields.gateRequestId.trim();
  // Checked before the read, so a mistyped id is no request rather than a database error.
  if (!UUID.test(id)) return { outcome: "no_gate_request" };
  const gate = await deps.store.getGateRequest(id);
  if (!gate) return { outcome: "no_gate_request" };
  if (gate.status !== "open") return { outcome: "already_closed" };
  if (gate.owner !== "didi") return { outcome: "not_didis_request" };
  const reply = readApprovalReply(
    {
      decision: fields.decision,
      // Windmill's list box can send a blank row; option names never hold spaces.
      options: fields.options.map((o) => o.trim()).filter((o) => o !== ""),
      feedback: fields.feedback,
      small_tweak: fields.smallTweak,
    },
    [],
  );
  if (!reply.answered) return { outcome: "not_answered", reason: reply.reason };
  const problem = approvalAnswerProblem(gate, reply);
  if (problem !== null) {
    return { outcome: "not_recorded", problem, options: requestOptions(gate) };
  }
  return recordAnswer(deps, gate, reply, "answer_form");
}

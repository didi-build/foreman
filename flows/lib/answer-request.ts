// The steps of Didi's Answer a request form (D-501, ../answer-request.ts): read and check the
// form's fields, and record the answer through the approval step's own code (./approval.ts).
// Only a request Didi owns, still open, is answered. An answer that breaks one of the form's rules
// records nothing and leaves the request open, with the rule's fixed note and the request's own
// option names in the result, since a form, unlike the page, has no link one answer closes.
import { approvalAnswerProblem, requestOptions } from "../../src/core/approvals.ts";
import { UUID } from "../../src/core/plans.ts";
import { readApprovalReply, recordAnswer, type RecordedAnswer } from "./approval.ts";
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

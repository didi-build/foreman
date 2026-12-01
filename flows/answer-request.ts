// Didi's Answer a request form (D-501): Didi answers one of the requests waiting for Didi by hand,
// until the approval pages that send each request to Didi are built (M4.1, M4.2). Started only by
// Didi from its page in the Windmill workspace, signed in, as Didi's other forms (D-295); never
// from a public or signed-token link, and no service, schedule, pass or other flow starts it.
// Didi copies the request's id from the daily check's "Questions waiting for Didi" and fills in
// the approval page's own fields (D-254, D-278). The same code reads, checks and records the answer
// verbatim, as `scope.via` `answer_form`, and what follows any answer follows in this run, such as
// a design item's move on its visual answer. The steps are in ./lib/answer-request.ts.
import {
  answerRequest,
  type AnswerRequestFields,
  type AnswerRequestResult,
} from "./lib/answer-request.ts";
import { withFlowDeps, type FlowDeps } from "./lib/compose.ts";
import { windmillEnvironment } from "./lib/windmill.ts";

export type { AnswerRequestFields, AnswerRequestResult };

export function run(
  deps: FlowDeps,
  fields: AnswerRequestFields,
): Promise<AnswerRequestResult> {
  return answerRequest(deps, fields);
}

/**
 * Didi's form: one plain field per value, each its own box (D-376). The decision and the size
 * call are choices of the approval page's own labels, which Windmill shows as dropdowns; the
 * check still refuses any other word sent. `options`, `feedback` and `smallTweak` may be left
 * empty: Approve on a request with options names one, and Request changes or Reject need feedback.
 */
export async function main(
  gateRequestId: string,
  decision: "Approve" | "Request changes" | "Reject",
  options: string[] = [],
  feedback: string = "",
  smallTweak: "" | "Yes, a small tweak" | "No, not a small tweak" = "",
): Promise<AnswerRequestResult> {
  const fields = { gateRequestId, decision, options, feedback, smallTweak };
  return withFlowDeps(windmillEnvironment(), (deps) => run(deps, fields));
}

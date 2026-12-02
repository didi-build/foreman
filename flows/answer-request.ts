// Didi's Answer a request form (D-501): Didi answers one of the requests waiting for Didi by hand,
// until the approval pages that send each request to Didi are built (M4.1, M4.2). Started only by
// Didi from its page in the Windmill workspace, signed in, as Didi's other forms (D-295); never
// from a public or signed-token link, and no service, schedule, pass or other flow starts it.
// Didi picks the request from a list of Didi's open requests (D-511), or pastes its id from the
// daily check, and fills in the approval page's own fields (D-254, D-278). The same code reads, checks and records the answer
// verbatim, as `scope.via` `answer_form`, and what follows any answer follows in this run, such as
// a design item's move on its visual answer. The steps are in ./lib/answer-request.ts.
import {
  answerRequest,
  openRequestChoices,
  type AnswerRequestFields,
  type AnswerRequestResult,
  type OpenRequestChoice,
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
 * The request list (D-511). Windmill shows a parameter typed `DynSelect_<name>` as a list filled
 * by the exported function `<name>`, run as a job of this same script, with its access: the
 * chosen row's `value`, the request's id, is the field's value, so a pasted id still works.
 */
export type DynSelect_openRequests = string;

export function openRequests(): Promise<OpenRequestChoice[]> {
  return withFlowDeps(windmillEnvironment(), (deps) => openRequestChoices(deps));
}

/**
 * Didi's form: one plain field per value, each its own box (D-376). The decision and the size
 * call are choices of the approval page's own labels, which Windmill shows as dropdowns; the
 * check still refuses any other word sent. `options`, `feedback` and `smallTweak` may be left
 * empty: Approve on a request with options names one, and Request changes or Reject need feedback.
 */
export async function main(
  gateRequestId: DynSelect_openRequests,
  decision: "Approve" | "Request changes" | "Reject",
  options: string[] = [],
  feedback: string = "",
  smallTweak: "" | "Yes, a small tweak" | "No, not a small tweak" = "",
): Promise<AnswerRequestResult> {
  const fields = { gateRequestId, decision, options, feedback, smallTweak };
  return withFlowDeps(windmillEnvironment(), (deps) => run(deps, fields));
}

// Didi's Answer a request form (D-501): Didi answers a request waiting for Didi by hand, until the
// approval pages are built (M4.1, M4.2). Started only by Didi from its page in the Windmill
// workspace, signed in (D-295); no link, service, schedule, pass or other flow starts it. Didi picks
// the request from a list (D-511), its options from a list of that request's own (D-534), and fills
// in the page's other fields (D-254, D-278). The same code checks and records the answer verbatim,
// as `scope.via` `answer_form`, and what follows it follows in this run (./lib/answer-request.ts).
import {
  answerRequest,
  openRequestChoices,
  requestOptionChoices,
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
 * Windmill shows a parameter typed `DynSelect_<name>` as a list to pick one row from, and
 * `DynMultiselect_<name>` one to pick several from, filled by the exported function `<name>` run as
 * a job of this script. It gets the form's values of the fields its parameters are named after,
 * and runs again when one changes. The rows' values are the field's, so the form's JSON still works.
 */
export type DynSelect_openRequests = string;
export type DynMultiselect_requestOptions = string[];

export function openRequests(): Promise<OpenRequestChoice[]> {
  return withFlowDeps(windmillEnvironment(), (deps) => openRequestChoices(deps));
}

export function requestOptions(gateRequestId: string): Promise<OpenRequestChoice[]> {
  return withFlowDeps(windmillEnvironment(), (deps) =>
    requestOptionChoices(deps, gateRequestId),
  );
}

/**
 * Didi's form: one plain field per value, each its own box (D-376). The decision and the size call
 * are the approval page's own labels, as dropdowns; the check still refuses any other word. The last
 * three may be left empty: Approve names one option, and Request changes or Reject need feedback.
 */
export async function main(
  gateRequestId: DynSelect_openRequests,
  decision: "Approve" | "Request changes" | "Reject",
  options: DynMultiselect_requestOptions = [],
  feedback: string = "",
  smallTweak: "" | "Yes, a small tweak" | "No, not a small tweak" = "",
): Promise<AnswerRequestResult> {
  const fields = { gateRequestId, decision, options, feedback, smallTweak };
  return withFlowDeps(windmillEnvironment(), (deps) => run(deps, fields));
}

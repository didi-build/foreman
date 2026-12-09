// Didi's own cancel of a work item (D-308 (2), O-97), or withdrawal of an idea with no work items
// (D-412, O-141), with Didi's reason, started by Didi from its Windmill page, signed in
// (O-90, D-295), or by a Claude session through Windmill's API with Didi's token limited to this
// form and answer_request, only when Didi's own message asks for that cancel (D-549): never from
// a public or signed-token link, and no service, schedule, pass or other flow starts it. By
// default it records the reason as Didi's cancel and takes the cancel step at once
// (src/core/cancel.ts): an item is cancelled once no run is active on it, its idea moves to
// Rejected once all its items are finished, a merged item finishes normally, and a withdrawn idea
// moves to Rejected; an idea with work items is refused with fixed text. `askCouncil` asks the
// Council instead, Didi's words as data (src/core/still-needed.ts), and starts its run. The close
// run starts if due (D-318). The kill switch and dry run write nothing; dry run says what it does.
// Didi picks the node from a list of what the cancel would take (D-519), or pastes its id. The
// steps are in ./lib/cancel-item.ts.
import {
  cancelItem,
  cancelItemChoices,
  type CancelItemChoice,
  type CancelItemInput,
  type CancelItemResult,
} from "./lib/cancel-item.ts";
import { withFlowDeps, type FlowDeps } from "./lib/compose.ts";
import { windmillEnvironment } from "./lib/windmill.ts";

export type { CancelItemInput, CancelItemResult };

export function run(deps: FlowDeps, input: CancelItemInput): Promise<CancelItemResult> {
  return cancelItem(deps, input);
}

/**
 * The item list (D-519), as the Answer a request form's request list (D-511): Windmill shows a
 * parameter typed `DynSelect_<name>` as a list filled by the exported function `<name>`, run as a
 * job of this same script, with its access. The chosen row's `value` is the node's id, so a
 * pasted id still works.
 */
export type DynSelect_cancellableItems = string;

export function cancellableItems(): Promise<CancelItemChoice[]> {
  return withFlowDeps(windmillEnvironment(), (deps) => cancelItemChoices(deps));
}

export async function main(
  nodeId: DynSelect_cancellableItems,
  reason: string,
  askCouncil: boolean = false,
): Promise<CancelItemResult> {
  const input = { nodeId, reason, askCouncil };
  return withFlowDeps(windmillEnvironment(), (deps) => run(deps, input));
}

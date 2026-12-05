// The steps of Didi's cancel form, f/foreman/cancel_item (../cancel-item.ts): the cancel or the
// Council's question it takes (D-308 (2), D-412), and the form's item list (D-519), the work items
// and ideas Didi's cancel would record now, in every project, so Didi picks one instead of copying
// its id from the daily check.
import {
  createCancels,
  stillNeededTopic,
  type DidiCancel,
} from "../../src/core/cancel.ts";
import type { CloseRunStart } from "../../src/core/pr-close.ts";
import {
  createStillNeeded,
  type StillNeededOpen,
} from "../../src/core/still-needed.ts";
import { closePass } from "./close-runs.ts";
import type { FlowDeps } from "./compose.ts";
import { councilPass, type CouncilPassStep } from "./council-runs.ts";

export interface CancelItemInput {
  /** The work item or idea: picked from the form's list, or its id as the daily check names it. */
  nodeId: string;
  /** Didi's reason, kept verbatim as data. */
  reason: string;
  /** Ask the Council whether the item is still needed instead of cancelling it now. */
  askCouncil?: boolean;
}

export type CancelItemResult =
  | { mode: "cancel"; cancel: DidiCancel; closeRuns: CloseRunStart[] }
  | { mode: "ask_council"; question: StillNeededOpen; council: CouncilPassStep[] };

/** Cancels the node with Didi's reason, or asks the Council whether it is still needed. */
export async function cancelItem(
  deps: FlowDeps,
  input: CancelItemInput,
): Promise<CancelItemResult> {
  if (input.askCouncil === true) {
    const question = await createStillNeeded(deps).askByDidi(
      input.nodeId,
      input.reason,
    );
    return {
      mode: "ask_council",
      question,
      council: question.opened
        ? await councilPass(deps, [stillNeededTopic(input.nodeId)])
        : [],
    };
  }
  const cancel = await createCancels(deps).cancelByDidi(input.nodeId, input.reason);
  return { mode: "cancel", cancel, closeRuns: await closePass(deps, [input.nodeId]) };
}

/** One row of the cancel form's list: the node's id, and the line Didi picks it by. */
export interface CancelItemChoice {
  value: string;
  label: string;
}

/** The most rows the list shows; a pasted id still works for any other node. */
export const MAX_CANCEL_CHOICES = 50;

/**
 * Each project's nodes Didi's cancel would record now (`didiChoices`, src/core/cancel.ts), by
 * project name, then the latest state change first. A label is the project's name, whether the
 * node is an item or an idea, its title and its state; the title is recorded data, which Windmill
 * shows as plain text in the list.
 */
export async function cancelItemChoices(deps: FlowDeps): Promise<CancelItemChoice[]> {
  const cancels = createCancels(deps);
  const projects = [...(await deps.store.listProjects())].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  const rows: CancelItemChoice[] = [];
  for (const project of projects) {
    const nodes = [...(await cancels.didiChoices(project.id))].sort(
      (a, b) =>
        b.stateSince.getTime() - a.stateSince.getTime() || a.id.localeCompare(b.id),
    );
    for (const node of nodes) {
      const kind = node.type === "idea" ? "idea" : "item";
      rows.push({
        value: node.id,
        label: `${project.name}: ${kind} "${node.title}", ${node.state.replace(/_/g, " ")}`,
      });
    }
  }
  return rows.slice(0, MAX_CANCEL_CHOICES);
}

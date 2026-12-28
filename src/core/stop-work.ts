// Didi stops a piece of work from its request in the app (ADR 0133, D-619): Didi's cancel
// (./cancel.ts) of the item the request is about and of every item that waits for it, since an item
// starts only once all that blocks it is done. For an idea it is every item of the idea, or, with
// none, the withdrawal of its plan. Plain logic over the injected store (D-162).
import {
  createCancels,
  workItemsOf,
  type CancelDeps,
  type DidiCancel,
} from "./cancel.ts";
import type { Node, StoreOps } from "./store.ts";

export type StopWork =
  /** Each node's cancel, in the order they were taken. */
  | { step: "stopped"; cancels: { nodeId: string; cancel: DidiCancel }[] }
  /** A switch holds the runner, or a run on the idea has to end first. Nothing was recorded. */
  | { step: "waits"; for: "kill_switch" | "dry_run" | "run_in_progress" };

/** The items to cancel: `starts` and all that waits for them, what waits first. */
async function withDependents(
  store: Pick<StoreOps, "getNode" | "listEdges">,
  starts: readonly Node[],
): Promise<Node[]> {
  const seen = new Set<string>();
  const ordered: Node[] = [];
  const visit = async (item: Node): Promise<void> => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    for (const { toNode } of await store.listEdges({
      fromNode: item.id,
      type: "blocks",
    })) {
      const waiting = await store.getNode(toNode);
      if (waiting) await visit(waiting);
    }
    // After all that waits for it, so none of those is freed to start in between.
    ordered.push(item);
  };
  for (const item of starts) await visit(item);
  return ordered;
}

/** Stops the work of a node with Didi's words. Repeating it cancels nothing twice. */
export async function stopWork(
  deps: CancelDeps,
  nodeId: string,
  words: string,
): Promise<StopWork> {
  const node = await deps.store.getNode(nodeId);
  if (!node) return { step: "stopped", cancels: [] };
  const items = node.type === "idea" ? await workItemsOf(deps.store, node.id) : [node];
  const nodes = items.length > 0 ? await withDependents(deps.store, items) : [node];
  const cancels = createCancels(deps);
  const done: { nodeId: string; cancel: DidiCancel }[] = [];
  for (const { id } of nodes) {
    const cancel = await cancels.cancelByDidi(id, words);
    if (
      cancel.recorded === false &&
      (cancel.reason === "kill_switch" ||
        cancel.reason === "dry_run" ||
        cancel.reason === "run_in_progress")
    )
      return { step: "waits", for: cancel.reason };
    done.push({ nodeId: id, cancel });
  }
  return { step: "stopped", cancels: done };
}

// Plans that wait for other plans (ADR 0135). A plan written in a thread can name the work it waits
// for. After "Build it" the runner keeps the build until every named piece of work is done. Whether
// a piece of work is done, still open or over is decided here only, for the runner and the app alike.
import type { AppWork } from "./app-workspace.ts";
import type { ChatRecord } from "./app-chats.ts";
import type { Closure, Node, Store } from "./store.ts";

/** `ended`: it is over and was not finished, so waiting for it alone would never end. */
export type WorkOutcome = "open" | "done" | "ended";

const ENDED_IDEA_STATES = new Set(["rejected", "parked"]);

/** How a piece of work stands: its idea, or the item it consists of, with all its items. */
export function workOutcome(
  root: Pick<Node, "state">,
  items: readonly Pick<Node, "state">[],
): WorkOutcome {
  if (ENDED_IDEA_STATES.has(root.state)) return "ended";
  const kept = items.filter(({ state }) => state !== "cancelled");
  if (items.length > 0 && kept.length === 0) return "ended";
  return kept.length > 0 && kept.every(({ state }) => state === "done")
    ? "done"
    : "open";
}

/** What Didi closed and archived in the app (ADR 0134). */
export interface Marks {
  ofWork(workId: string): Closure | undefined;
  ofProject(projectId: string): Closure | undefined;
}

export function marksOf(closures: readonly Closure[]): Marks {
  return {
    ofWork: (id) => closures.find(({ workId }) => workId === id),
    ofProject: (id) => closures.find(({ projectId }) => projectId === id),
  };
}

/**
 * The outcome with Didi's marks. A closed plan is as Didi said. Work in an archived project goes no
 * further, so a plan that waits for it asks Didi. Taking the mark back undoes either.
 */
export function withMarks(
  outcome: WorkOutcome,
  work: { id: string; projectId: string },
  marks: Marks,
): WorkOutcome {
  const closed = marks.ofWork(work.id);
  if (closed !== undefined) return closed.mark === "already_done" ? "done" : "ended";
  const isArchived = marks.ofProject(work.projectId) !== undefined;
  return isArchived && outcome === "open" ? "ended" : outcome;
}

/** One outcome for several pieces of work: done once all are, and ended as soon as one is. */
export function outcomeOfAll(outcomes: readonly WorkOutcome[]): WorkOutcome {
  if (outcomes.includes("ended")) return "ended";
  return outcomes.every((outcome) => outcome === "done") ? "done" : "open";
}

/** The items a piece of work was split into, with those that rework them. */
async function itemsOf(store: Store, root: Node): Promise<Node[]> {
  const items = new Map<string, Node>();
  const add = async (id: string): Promise<void> => {
    if (items.has(id)) return;
    const node = await store.getNode(id);
    if (node?.type !== "work_item") return;
    items.set(id, node);
    for (const { fromNode } of await store.listEdges({ toNode: id, type: "reworks" }))
      await add(fromNode);
  };
  if (root.type === "work_item") await add(root.id);
  for (const { toNode } of await store.listEdges({
    fromNode: root.id,
    type: "split_into",
  }))
    await add(toNode);
  return [...items.values()];
}

/** How a piece of work stands in the store. A thread with no idea yet is open. */
async function outcomeOf(
  store: Store,
  workId: string,
  marks: Marks,
): Promise<WorkOutcome> {
  const root = await store.getNode(workId);
  return root === null
    ? withMarks("open", { id: workId, projectId: "" }, marks)
    : withMarks(workOutcome(root, await itemsOf(store, root)), root, marks);
}

/** Whether a tapped build still has to wait, unless Didi started it anyway. */
export async function mustWait(
  store: Store,
  { plan, build }: Pick<ChatRecord, "plan" | "build">,
): Promise<boolean> {
  if (build?.startedAnyway) return false;
  const waitsOn = plan.draft?.waitsOn ?? [];
  if (waitsOn.length === 0) return false;
  const marks = marksOf(await store.listClosures());
  const outcomes = await Promise.all(waitsOn.map((id) => outcomeOf(store, id, marks)));
  return outcomeOfAll(outcomes) !== "done";
}

/** A request that belongs to no piece of work is shown as one, under the request's own id. */
const isRequestOnly = ({ id, needs }: AppWork): boolean =>
  needs.some((need) => need.kind === "request" && need.id === id);

/** The work a thread's plan may wait for: any still open or done, but not what waits for it. */
export function canWaitFor(works: readonly AppWork[], threadId: string): AppWork[] {
  const waiting = new Set([threadId]);
  for (let before = 0; before < waiting.size;) {
    before = waiting.size;
    for (const { id, waitsOn } of works)
      if (waitsOn.some(({ workId }) => waiting.has(workId))) waiting.add(id);
  }
  return works.filter(
    (work) => !waiting.has(work.id) && work.closed === null && !isRequestOnly(work),
  );
}

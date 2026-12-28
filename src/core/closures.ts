// Closing a plan and archiving a project in Foreman's app (ADR 0134). Both are marks beside
// Foreman's own records, so Didi can take either back and the work goes on where it was. While a
// mark stands, the runner starts no agent run for the work (./runs.ts), merges nothing (./merge.ts)
// and asks Didi nothing about it. A run that is already going finishes, as in a paused project
// (./project-pause.ts). A cancel (./cancel.ts) is something else: it moves the item and is final.
import { storableText } from "./storable-text.ts";
import type { Closure, ClosureMark, Node, StoreOps } from "./store.ts";

/** The longest reason Didi can give. The table checks the same (migration 0059). */
export const MAX_REASON_CHARS = 2000;

/** What Didi sends from the app: a mark on one plan or one project, or `reopened`. */
export interface ClosureChange {
  workId: string | null;
  projectId: string | null;
  mark: ClosureMark | "reopened";
  reason: string;
}

const MARKS_OF_WORK = ["wont_do", "already_done", "reopened"] as const;
const MARKS_OF_PROJECT = ["archived", "reopened"] as const;

/** Reads what the app sent. Null when it is not one mark on one plan or project. */
export function readClosureChange(
  fields: Record<string, unknown>,
): ClosureChange | null {
  const { workId = null, projectId = null, reason = "" } = fields;
  if (typeof reason !== "string" || reason.length > MAX_REASON_CHARS) return null;
  const words = storableText(reason).trim();
  if (typeof workId === "string" && projectId === null) {
    const mark = MARKS_OF_WORK.find((known) => known === fields.mark);
    return mark ? { workId, projectId, mark, reason: words } : null;
  }
  if (typeof projectId === "string" && workId === null) {
    const mark = MARKS_OF_PROJECT.find((known) => known === fields.mark);
    return mark ? { workId, projectId, mark, reason: words } : null;
  }
  return null;
}

/** Why the runner leaves a piece of work alone. */
export type SetAside = "project_archived" | "work_closed";

export interface SetAsides {
  hasProject(projectId: string): boolean;
  /** For a plan by its own id, such as a thread that has no idea yet. */
  hasWork(workId: string): boolean;
  /** For an idea or any item, through the plan it belongs to. */
  of(node: Pick<Node, "id" | "projectId">): Promise<SetAside | null>;
}

/** The plan a node belongs to: its idea, or the item it reworks and that item's idea. */
async function workIdOf(
  store: Pick<StoreOps, "listEdges">,
  nodeId: string,
): Promise<string> {
  const seen = new Set<string>();
  let at = nodeId;
  for (;;) {
    seen.add(at);
    const [idea] = await store.listEdges({ toNode: at, type: "split_into" });
    const [rework] = idea
      ? []
      : await store.listEdges({ fromNode: at, type: "reworks" });
    const parent = idea?.fromNode ?? rework?.toNode;
    if (parent === undefined || seen.has(parent)) return at;
    at = parent;
  }
}

/** Everything Didi closed or archived, as it stands now. */
export async function readSetAsides(
  store: Pick<StoreOps, "listClosures" | "listEdges">,
): Promise<SetAsides> {
  const closures = await store.listClosures();
  const idsOf = (key: "workId" | "projectId") =>
    new Set(closures.flatMap((closure: Closure) => closure[key] ?? []));
  const works = idsOf("workId");
  const projects = idsOf("projectId");
  return {
    hasProject: (projectId) => projects.has(projectId),
    hasWork: (workId) => works.has(workId),
    async of({ id, projectId }) {
      if (projects.has(projectId)) return "project_archived";
      if (works.size === 0) return null;
      return works.has(await workIdOf(store, id)) ? "work_closed" : null;
    },
  };
}

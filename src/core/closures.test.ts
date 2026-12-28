// Seam: what the app may mark as closed, and which work a mark covers (unit, ADR 0134). Where the
// runner holds back is tested there: ./runs.test.ts, test/merge.test.ts and the flows' tests.
import { describe, expect, it } from "vitest";

import { MAX_REASON_CHARS, readClosureChange, readSetAsides } from "./closures.ts";
import type { Closure, Edge, EdgeType } from "./store.ts";

describe("a mark from the app", () => {
  it.each([
    [
      { workId: "w1", mark: "wont_do", reason: " Not needed " },
      { workId: "w1", projectId: null, mark: "wont_do", reason: "Not needed" },
    ],
    [
      { workId: "w1", mark: "reopened" },
      { workId: "w1", projectId: null, mark: "reopened", reason: "" },
    ],
    [
      { projectId: "p1", mark: "archived" },
      { workId: null, projectId: "p1", mark: "archived", reason: "" },
    ],
  ])("reads %j", (fields, change) => {
    expect(readClosureChange(fields)).toEqual(change);
  });

  it.each([
    {},
    { workId: "w1" },
    { mark: "wont_do" },
    { workId: "w1", mark: "archived" },
    { projectId: "p1", mark: "wont_do" },
    { workId: "w1", projectId: "p1", mark: "reopened" },
    { workId: 1, mark: "wont_do" },
    { workId: "w1", mark: "wont_do", reason: 1 },
    { workId: "w1", mark: "wont_do", reason: "x".repeat(MAX_REASON_CHARS + 1) },
  ])("refuses %j", (fields) => {
    expect(readClosureChange(fields)).toBeNull();
  });
});

describe("the work a mark covers", () => {
  const edges: [from: string, to: string, type: EdgeType][] = [
    ["idea", "item", "split_into"],
    ["rework", "item", "reworks"],
    ["item", "other", "blocks"],
  ];
  const read = (closure: Partial<Closure>) =>
    readSetAsides({
      listClosures: async () => [closure as Closure],
      listEdges: async ({ fromNode, toNode, type }) =>
        edges
          .filter(
            ([from, to, kind]) =>
              kind === type && (fromNode ?? from) === from && (toNode ?? to) === to,
          )
          .map(([from, to]) => ({ fromNode: from, toNode: to }) as Edge),
    });
  const node = (id: string, projectId = "p1") => ({ id, projectId });

  it("is the plan's idea, its items and their rework, and nothing else", async () => {
    const setAsides = await read({ workId: "idea", projectId: null, mark: "wont_do" });
    for (const id of ["idea", "item", "rework"])
      expect(await setAsides.of(node(id)), id).toBe("work_closed");
    expect(await setAsides.of(node("other"))).toBeNull();
    expect(setAsides.hasWork("idea")).toBe(true);
  });

  it("is everything in an archived project", async () => {
    const setAsides = await read({ workId: null, projectId: "p1", mark: "archived" });
    expect(await setAsides.of(node("item"))).toBe("project_archived");
    expect(await setAsides.of(node("item", "p2"))).toBeNull();
    expect(setAsides.hasProject("p1")).toBe(true);
  });
});

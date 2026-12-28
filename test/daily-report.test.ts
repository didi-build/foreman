// Seam: the numbers kept from a daily check (ADR 0126 slice 3b), on a check generated from the
// memory store with the real contracts, and the order of states held to those contracts. Made-up
// data only.
import { describe, expect, it } from "vitest";

import { run as dailyCheck } from "../flows/daily-check.ts";
import { FORWARD_ORDER, SIDE_STATES, dailyReportOf } from "../src/core/daily-report.ts";
import { createFlowFixture } from "./flows/flow-fixture.ts";

async function fixtureCheck() {
  const f = await createFlowFixture();
  await f.node("blocked", { title: "Build the page" });
  const [, { json }] = (await dailyCheck(f.deps)).render_all;
  return { contracts: f.deps.contracts, check: json.check };
}

describe("the numbers of a daily check (unit, ADR 0126)", () => {
  it("places every state of the contracts either on the way to done or to the side", async () => {
    const { contracts } = await fixtureCheck();
    const known = new Set([...FORWARD_ORDER, ...SIDE_STATES]);
    expect(Object.keys(contracts.states).filter((state) => !known.has(state))).toEqual(
      [],
    );
  });

  it("counts each item that took a step forward once, and no return, escalation or cancel", async () => {
    const { check } = await fixtureCheck();
    const [project] = check.projects;
    if (project === undefined) throw new Error("the fixture has a project");
    const move = (nodeId: string, fromState: string, toState: string) => ({
      nodeId,
      title: nodeId,
      state: toState,
      stateLabel: toState,
      fromState,
      fromLabel: fromState,
      toState,
      toLabel: toState,
      at: check.generatedAt,
      actorKind: "runner" as const,
      reason: "Words that must not be kept",
    });
    const question = (waitingForMinutes: number, blocking: boolean) => ({
      gateRequestId: "request",
      nodeId: null,
      title: null,
      kind: "scope" as const,
      blocking,
      waitingSince: check.generatedAt,
      waitingForMinutes,
      question: "Words that must not be kept",
    });
    const report = dailyReportOf({
      ...check,
      projects: [
        {
          ...project,
          questions: [question(30, true), question(90, false)],
          moved: [
            move("forward", "ready_for_dev", "in_development"),
            move("forward", "in_development", "in_qa_review"),
            move("returned", "in_qa_review", "in_development"),
            move("escalated", "in_development", "escalated_to_council"),
            move("came back", "escalated_to_council", "in_development"),
            move("cancelled", "ready_for_dev", "cancelled"),
          ],
          spend: { ...project.spend, costUsd: 0.5 },
        },
        { ...project, spend: { ...project.spend, costUsd: 0.25 } },
      ],
    });
    expect(report).toEqual({
      madeAt: check.generatedAt,
      movedForward: 1,
      waitingForDidi: 2,
      blockingForDidi: 1,
      longestWaitMinutes: 90,
      spentUsd: 0.75,
      scans: 0,
      scansFailed: 0,
      scanFindings: 0,
      scanNewIdeas: 0,
    });
  });

  it("counts only the scans of the check's own 24 hours", async () => {
    const { check } = await fixtureCheck();
    const [project] = check.projects;
    if (project === undefined) throw new Error("the fixture has a project");
    const scanned = (
      lastScanAt: Date,
      outcome: "scanned" | "failed",
      findings = 0,
    ) => ({
      ...project,
      scan: {
        ...project.scan,
        lastScanAt,
        outcome,
        findings,
        newIdeas: findings > 0 ? [{ nodeId: "n", title: "A title" } as never] : [],
      },
    });
    const { from } = check.window;
    expect(
      dailyReportOf({
        ...check,
        projects: [
          scanned(from, "scanned", 3),
          scanned(from, "failed"),
          scanned(new Date(from.getTime() - 1), "scanned", 9),
        ],
      }),
    ).toMatchObject({ scans: 2, scansFailed: 1, scanFindings: 3, scanNewIdeas: 1 });
  });
});

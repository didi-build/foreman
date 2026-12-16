// Seam: the run-end flow for a run the model provider refused for its key (N-125, D-568), with a
// fake agent runtime on the memory store and the real contracts of both machines and the real
// guards: a refused Triage run, Developer run or Council run goes straight to Didi with one
// question that names the provider and the key's paths, with no re-run, no failure count and no
// Council run; any other provider failure keeps its own rules. The pure helpers are in
// test/key-refusals.test.ts.
import { describe, expect, it } from "vitest";

import { run as dispatch } from "../../flows/dispatch.ts";
import { run as reconcileFlow } from "../../flows/reconcile.ts";
import { run as recordRunEnd } from "../../flows/record-run-end.ts";
import type { AgentRunResult } from "../../src/adapters/agent-runtime/runtime.ts";
import { escalationTopic } from "../../src/core/guards/escalation.ts";
import { keyRefusedRef } from "../../src/core/key-refusals.ts";
import { createLibrary } from "../../src/core/library.ts";
import type { AgentRole, Node } from "../../src/core/store.ts";
import { DIRECTION, PLAN, REPO_MAP } from "../triage-fixture.ts";
import { REPO } from "../reconcile-fixture.ts";
import {
  createFlowFixture,
  discussionAsSent,
  type FlowFixture,
} from "./flow-fixture.ts";

const RESULT: AgentRunResult = {
  outcome: "success",
  detail: "done",
  finalText: "never stored",
  turns: 2,
  costUsd: 0.05,
  minutes: 1,
  tokens: { uncachedInput: 100, cachedInput: 900, output: 50 },
  model: "claude-sonnet-5-5",
};

/** A run the provider refused: no turn, the provider's status and type kept (D-385). */
function refused(status: number): AgentRunResult {
  return {
    ...RESULT,
    outcome: "fail",
    detail: "job_failed",
    turns: 0,
    finalText: "",
    failure: {
      providerStatus: status,
      providerType: "authentication_error",
      error: `the model provider answered ${status}`,
    },
  };
}

function ticking(t: FlowFixture) {
  const read = t.clock.now;
  t.clock.now = () => {
    t.advanceMinutes(1 / 60);
    return read();
  };
}

/** Every role's bot file names its key path for every provider the test's runs use. */
function withKeyPaths(f: FlowFixture) {
  for (const role of Object.keys(f.deps.bots) as AgentRole[]) {
    const bot = f.deps.bots[role];
    f.deps.bots[role] = {
      ...bot,
      keyPaths: new Proxy({} as Record<string, string>, {
        get: (_, provider) => `projects/{project}/models/${String(provider)}`,
        has: () => true,
      }),
    };
  }
}

async function live(f: FlowFixture) {
  ticking(f);
  await f.live();
  withKeyPaths(f);
}

/** An idea whose plan the planning chat accepted (D-261), started in Triage by the pass. */
async function triageRun(f: FlowFixture): Promise<{ idea: Node; runId: string }> {
  f.repoMaps.put(REPO, REPO_MAP);
  const idea = await f.node("plan_accepted", {
    type: "idea",
    track: null,
    ownerRole: "runner",
    title: "Settings page",
    body: { description: "A settings page for the rehearsal app." },
    agentReady: false,
  });
  const library = createLibrary(f.deps);
  await library.recordDecision({
    projectId: f.projectId,
    nodeId: idea.id,
    kind: "product_direction",
    scope: {},
    textVerbatim: DIRECTION,
    byActor: "council",
  });
  await library.recordDecision({
    projectId: f.projectId,
    nodeId: idea.id,
    kind: "council_decision",
    scope: { kind: "plan_accepted" },
    textVerbatim: PLAN,
    byActor: "council",
  });
  await reconcileFlow(f.deps);
  const start = f.tasksFor.at(-1);
  if (start?.run.bot !== "triage") throw new Error("Triage was not started");
  return { idea, runId: start.run.id };
}

async function developing(f: FlowFixture): Promise<{ node: Node; runId: string }> {
  const node = await f.node("ready_for_dev");
  const first = await dispatch(f.deps, { nodeId: node.id, role: "developer" });
  if (first.outcome !== "started") throw new Error("the Developer was not started");
  return { node, runId: first.runId };
}

async function endWith(f: FlowFixture, runId: string, result: AgentRunResult) {
  f.runtime.status.set(runId, { state: "finished", result });
  return recordRunEnd(f.deps, { runId });
}

/** The one open question for Didi on the item's topic. */
async function didiQuestion(f: FlowFixture, nodeId: string) {
  const gate = await f.store.findOpenGateRequest(f.projectId, escalationTopic(nodeId));
  expect(gate).toMatchObject({ owner: "didi", kind: "escalation", blocking: true });
  return gate?.payload as { question: string; [key: string]: unknown };
}

describe("a run the model provider refused for its key (flow: fake runtime, N-125, D-568)", () => {
  it("sends a refused Triage run straight to Didi: no re-run and no Council run", async () => {
    const f = await createFlowFixture();
    await live(f);
    const { idea, runId } = await triageRun(f);
    const run = await f.store.getRun(runId);
    const starts = f.tasksFor.length;

    const ended = await endWith(f, runId, refused(401));
    expect(ended).toMatchObject({
      outcome: "recorded",
      report: { outcome: "fail" },
      keyRefused: {
        recorded: true,
        escalation: { outcome: "applied", toState: "escalated_to_council" },
        council: [
          {
            step: "key_refused",
            didi: { step: "to_didi", move: { outcome: "applied" } },
          },
        ],
      },
      triage: [{ step: "not_in_triage" }],
    });
    // Nothing started: no second Triage run and no Council run.
    expect(f.tasksFor).toHaveLength(starts);
    expect((await f.store.getNode(idea.id))?.state).toBe("escalated_to_didi");
    const transitions = await f.store.listTransitions(idea.id);
    expect(transitions.at(-1)?.triggerRef).toBe(`key_refused_to_didi:${runId}`);

    const payload = await didiQuestion(f, idea.id);
    expect(payload.question).toBe(
      `The model provider ${run?.provider} refused the key for this item's triage run (HTTP 401). A re-run or the Council cannot fix a key, so it was not tried again. The run reads the key at projects/rehearsal/models/${run?.provider}. Check or replace the key, then answer to run it again.`,
    );
    expect(payload).toMatchObject({
      refusedRunId: runId,
      provider: run?.provider,
      status: 401,
      keyPaths: { own: `projects/rehearsal/models/${run?.provider}` },
      returnState: "triage",
    });

    // A repeated trigger writes nothing new and starts nothing.
    const again = await recordRunEnd(f.deps, { runId });
    expect(again).toMatchObject({ outcome: "already_recorded" });
    expect(f.tasksFor).toHaveLength(starts);
    expect(await f.store.listTransitions(idea.id)).toHaveLength(transitions.length);
    expect(
      (await f.store.listEvidence({ nodeId: idea.id, kind: "agent_report" })).filter(
        (e) => e.ref === keyRefusedRef(runId),
      ),
    ).toHaveLength(1);
  });

  it("names the shared key's path too when the shared keys are set (D-499)", async () => {
    const f = await createFlowFixture();
    await live(f);
    await f.setting("shared_model_keys", { project: "shared-keys" });
    const { node, runId } = await developing(f);
    const run = await f.store.getRun(runId);
    await endWith(f, runId, refused(403));
    const payload = await didiQuestion(f, node.id);
    expect(payload.question).toContain("(HTTP 403)");
    expect(payload.question).toContain(
      `The run reads the project's own key at projects/rehearsal/models/${run?.provider}, or the shared key at projects/shared-keys/models/${run?.provider} when the project has none.`,
    );
  });

  it("sends a refused Developer run to Didi without counting it or starting another run", async () => {
    const f = await createFlowFixture();
    await live(f);
    const { node, runId } = await developing(f);
    const starts = f.tasksFor.length;
    const ended = await endWith(f, runId, refused(401));
    expect(ended).toMatchObject({
      outcome: "recorded",
      keyRefused: {
        escalation: { outcome: "applied", toState: "escalated_to_council" },
        council: [{ step: "key_refused", didi: { step: "to_didi" } }],
      },
    });
    expect(f.tasksFor).toHaveLength(starts);
    expect((await f.store.getNode(node.id))?.state).toBe("escalated_to_didi");
    expect(await f.store.getCounter(node.id, "failure")).toBe(0);
    expect(
      await f.store.listEvidence({ nodeId: node.id, kind: "failure_count" }),
    ).toEqual([]);
    // The key's value is never in the question: the runner never reads it here.
    expect((await didiQuestion(f, node.id)).question).not.toMatch(/sk-|Bearer/);
  });

  it("sends an escalation to Didi when the Council's own run is refused for its key", async () => {
    const f = await createFlowFixture();
    await live(f);
    const { node, runId } = await developing(f);
    const stopped = await endWith(f, runId, {
      ...RESULT,
      detail: "needs_decision",
      needsDecision: { reason: "Which of two settings pages is meant?" },
    });
    const council =
      "councilRuns" in stopped ? stopped.councilRuns?.[0]?.result : undefined;
    if (council?.outcome !== "started") throw new Error("the Council was not started");
    const starts = f.tasksFor.length;

    const ended = await endWith(f, council.runId, {
      ...refused(401),
      ...discussionAsSent(f, council.runId),
    });
    expect(ended).toMatchObject({
      outcome: "recorded",
      keyRefused: {
        recorded: true,
        council: [{ step: "key_refused", didi: { step: "to_didi" } }],
      },
    });
    expect(ended).not.toHaveProperty("keyRefused.escalation");
    expect(f.tasksFor).toHaveLength(starts);
    expect((await f.store.getNode(node.id))?.state).toBe("escalated_to_didi");
    expect((await didiQuestion(f, node.id)).question).toContain(
      "this item's council run",
    );
  });

  it("keeps a provider failure that is not about the key on its own rules: Triage runs again", async () => {
    const f = await createFlowFixture();
    await live(f);
    const { idea, runId } = await triageRun(f);
    const ended = await endWith(f, runId, refused(500));
    expect(ended).not.toHaveProperty("keyRefused");
    expect(ended).toMatchObject({
      triage: [{ step: "start", result: { outcome: "started" } }],
    });
    expect((await f.store.getNode(idea.id))?.state).toBe("triage");
  });

  it("records nothing in dry run", async () => {
    const f = await createFlowFixture();
    ticking(f);
    withKeyPaths(f);
    await f.live();
    const { node, runId } = await developing(f);
    await f.setting("dry_run", true);
    expect(await endWith(f, runId, refused(401))).toMatchObject({
      outcome: "would_record",
    });
    expect(
      (await f.store.listEvidence({ nodeId: node.id, kind: "agent_report" })).filter(
        (e) => e.ref === keyRefusedRef(runId),
      ),
    ).toEqual([]);
  });
});

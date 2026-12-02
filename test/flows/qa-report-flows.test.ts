// Seam: the run-end flow with a fake agent runtime and a recording stand-in for the QA App's posts
// (src/adapters/github/qa-reports-fake.ts), on the memory store with the real machine-2 contracts
// and guards: once a QA review run's end is recorded, its verdict is posted on the pull request
// as the QA check run and one comment, once, and nothing about the item's move changes (D-160,
// D-513).
import { describe, expect, it } from "vitest";

import { run as dispatch } from "../../flows/dispatch.ts";
import { run as recordRunEnd } from "../../flows/record-run-end.ts";
import type { AgentRunResult } from "../../src/adapters/agent-runtime/runtime.ts";
import { QA_CHECK_NAME, QA_COMMENT_MARKER } from "../../src/core/qa-report.ts";
import type { Json } from "../../src/core/store.ts";
import { HEAD } from "../reconcile-fixture.ts";
import { createFlowFixture, type FlowFixture } from "./flow-fixture.ts";

const RESULT: AgentRunResult = {
  outcome: "success",
  detail: "done",
  finalText: "never stored",
  turns: 12,
  costUsd: 0.4,
  minutes: 6,
  tokens: { uncachedInput: 100, cachedInput: 900, output: 50 },
  model: "claude-sonnet-5-5",
};

/** Makes the clock move one second at each read, as a real clock moves between steps. */
function ticking(t: FlowFixture) {
  const read = t.clock.now;
  t.clock.now = () => {
    t.advanceMinutes(1 / 60);
    return read();
  };
}

/** A code item whose Developer reported done on HEAD (PR 7), and QA's review run started on it. */
async function inReview() {
  const f = await createFlowFixture();
  ticking(f);
  await f.live();
  const node = await f.node("ready_for_dev");
  const started = await dispatch(f.deps, { nodeId: node.id, role: "developer" });
  if (started.outcome !== "started") throw new Error("the Developer was not started");
  const ciId = await f.evidence(
    node.id,
    "ci_run",
    { conclusion: "success", pr: 7, changedPaths: ["src/a.ts"] },
    { commitSha: HEAD },
  );
  await f.evidence(node.id, "docs_note", { impact: "none" }, { commitSha: HEAD });
  f.runtime.status.set(started.runId, { state: "finished", result: RESULT });
  const reported = await recordRunEnd(f.deps, { runId: started.runId });
  const qa = "qaRuns" in reported ? reported.qaRuns?.[0]?.result : undefined;
  if (qa?.outcome !== "started") throw new Error("QA was not started");
  const project = await f.store.getProject(f.projectId);
  return { f, node, ciId, qaRun: qa.runId, repo: project?.repo ?? "" };
}

/** QA's verdict, as the state API records it during the run, and the run's end. */
async function qaEnds(
  f: FlowFixture,
  nodeId: string,
  runId: string,
  verdict: { [key: string]: Json },
) {
  await f.evidence(nodeId, "qa_verdict", verdict, { commitSha: HEAD, runId });
  f.runtime.status.set(runId, {
    state: "finished",
    result: { ...RESULT, structured: verdict },
  });
  return recordRunEnd(f.deps, { runId });
}

describe("QA's verdict on the pull request (flow: fake adapters, D-160, D-513)", () => {
  it("posts a fail once, as the QA check with each finding on its lines and as a comment on the PR, and the fail move goes on", async () => {
    const { f, node, ciId, qaRun, repo } = await inReview();
    const verdict = {
      verdict: "fail",
      findings: [
        {
          path: "src/a.ts",
          startLine: 3,
          endLine: 5,
          note: "The helper throws on an empty list.\nA fix must return [].",
        },
      ],
      evidenceIds: [ciId],
    };
    expect(await qaEnds(f, node.id, qaRun, verdict)).toMatchObject({
      outcome: "recorded",
      move: { outcome: "applied", toState: "in_development" },
      qaReport: {
        step: "posted",
        pullRequest: 7,
        check: { posted: true },
        comment: { posted: true },
      },
    });
    const short = HEAD.slice(0, 7);
    expect(f.deps.qaReports).toMatchObject({
      checks: [
        {
          repo,
          check: {
            name: QA_CHECK_NAME,
            headSha: HEAD,
            conclusion: "failure",
            title: `QA: fail on ${short} (round 1)`,
            annotations: [
              {
                path: "src/a.ts",
                startLine: 3,
                endLine: 5,
                message: "The helper throws on an empty list.\nA fix must return [].",
              },
            ],
          },
        },
      ],
      comments: [{ repo, pullRequest: 7 }],
    });
    const fake = f.deps.qaReports as unknown as { comments: { body: string }[] };
    expect(fake.comments[0]?.body).toBe(
      [
        QA_COMMENT_MARKER,
        `**QA: fail on ${short} (round 1)**`,
        "",
        "QA found 1 blocking problem:",
        "",
        "1. `src/a.ts`, lines 3 to 5: The helper throws on an empty list. A fix must return [].",
        "",
        `_Posted by Foreman for its QA bot. A new commit gets a new QA comment; the QA check on ${short} shows this verdict too._`,
      ].join("\n"),
    );
    // The end is recorded once: a repeated trigger posts nothing more.
    expect(await recordRunEnd(f.deps, { runId: qaRun })).toMatchObject({
      outcome: "already_recorded",
    });
    expect(fake.comments).toHaveLength(1);
  });

  it("posts a pass as a successful check and a comment, with what QA saw outside the item made safe to show", async () => {
    const { f, node, ciId, qaRun } = await inReview();
    await qaEnds(f, node.id, qaRun, {
      verdict: "pass",
      findings: [],
      evidenceIds: [ciId],
      outOfScopeFindings: [
        { title: "Ask @someone about <b>this</b>", detail: "docs/help.md line 4." },
      ],
    });
    const fake = f.deps.qaReports as unknown as {
      checks: { check: { conclusion: string; annotations: unknown[] } }[];
      comments: { body: string }[];
    };
    expect(fake.checks[0]?.check).toMatchObject({
      conclusion: "success",
      annotations: [],
    });
    const body = fake.comments[0]?.body ?? "";
    expect(body).toContain("QA found no blocking problem.");
    expect(body).toContain(
      "Seen outside this item, sent to the Council as new ideas:\n- Ask @​someone about &lt;b>this&lt;/b>",
    );
  });

  it("never holds up the run's end or its move when GitHub refuses the posts", async () => {
    const { f, node, ciId, qaRun } = await inReview();
    const fake = f.deps.qaReports as unknown as { refuse: string | null };
    fake.refuse = "the QA App's check token was refused";
    expect(
      await qaEnds(f, node.id, qaRun, {
        verdict: "fail",
        findings: [{ path: "src/a.ts", startLine: 1, endLine: 1, note: "wrong" }],
        evidenceIds: [ciId],
      }),
    ).toMatchObject({
      outcome: "recorded",
      move: { outcome: "applied", toState: "in_development" },
      qaReport: {
        step: "posted",
        check: { posted: false, reason: "the QA App's check token was refused" },
        comment: { posted: false },
      },
    });
  });

  it("posts nothing for a QA run that recorded no verdict", async () => {
    const { f, qaRun } = await inReview();
    f.runtime.status.set(qaRun, { state: "finished", result: RESULT });
    expect(await recordRunEnd(f.deps, { runId: qaRun })).toMatchObject({
      outcome: "recorded",
      qaReport: { step: "skipped", reason: "no_verdict" },
    });
    const fake = f.deps.qaReports as unknown as {
      checks: unknown[];
      comments: unknown[];
    };
    expect(fake.checks).toEqual([]);
    expect(fake.comments).toEqual([]);
  });
});

describe("QA's posts stay within GitHub's size bound (unit: src/core/qa-report.ts, D-513)", () => {
  it("cuts a very long verdict and says so, in both the check's summary and the comment", async () => {
    const { qaCheckOf, qaCommentOf, MAX_POST_CHARS } =
      await import("../../src/core/qa-report.ts");
    const verdict = {
      verdict: "fail" as const,
      headSha: HEAD,
      round: 1,
      findings: Array.from({ length: 60 }, (_, i) => ({
        path: `src/f${i}.ts`,
        startLine: 1,
        endLine: 1,
        note: "x".repeat(1990),
      })),
      outOfScope: [],
    };
    const check = qaCheckOf(verdict);
    expect(check.annotations).toHaveLength(50);
    for (const text of [check.summary, qaCommentOf(verdict)]) {
      expect(text.length).toBeLessThan(MAX_POST_CHARS + 100);
      expect(text).toContain("(Cut here: the full verdict is in Foreman's records.)");
    }
  });
});

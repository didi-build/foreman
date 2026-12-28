// Seam: unit, on the memory store with the real machine-2 contracts and guards and the fake
// GitHub. The runner's merge (src/core/merge.ts, build plan M3.3, D-218): the merge guard decides,
// the squash merge names the head the guards checked, the merge commit and the move are written
// only after GitHub merged, a failure after the merge is recovered without merging or recording
// twice, and a privileged-path PR opens one gate request for its head and waits for Didi.
import { describe, expect, it } from "vitest";

import { approvalDecision } from "../src/core/approvals.ts";
import { createBuilderRuns } from "../src/core/builder-runs.ts";
import type { GitHub } from "../src/core/github.ts";
import { mergeCommitKey } from "../src/core/github-ingest.ts";
import { visualApprovalTopic } from "../src/core/guards/design.ts";
import { createLibrary } from "../src/core/library.ts";
import { privilegedPathTopic } from "../src/core/merge.ts";
import { reconcile } from "../src/core/reconcile.ts";
import { createRunReports } from "../src/core/run-reports.ts";
import { createMemoryStore } from "../src/core/memory-store.ts";
import type { Closure, Store } from "../src/core/store.ts";
import { NEW, PR, setupMerge as setup } from "./merge-fixture.ts";
import { HEAD, REPO } from "./reconcile-fixture.ts";

describe("the merge on a QA pass (unit: src/core/merge.ts, M3.3)", () => {
  it("squash-merges at the checked head, then records the merge commit and the move", async () => {
    const t = await setup();
    await t.passedOn(HEAD);

    const result = await t.merges().mergeOnPass(t.node.id, t.trigger);

    expect(result).toMatchObject({ outcome: "applied", failedGuards: [] });
    expect(t.github.merges).toEqual([{ repo: REPO, number: PR, headSha: HEAD }]);
    expect(await t.state()).toBe("verifying_on_staging");
    const [check] = await t.kinds("merge_check");
    expect(check).toMatchObject({
      commitSha: HEAD,
      payload: { pr: PR, mergeable: true },
      recordedBy: "runner",
    });
    const [merge] = await t.kinds("merge_commit");
    expect(merge).toMatchObject({
      commitSha: result.mergeCommitSha,
      ref: mergeCommitKey(REPO, PR),
      payload: { pr: PR },
    });
    const [move] = await t.transitions(t.node.id);
    expect(move).toMatchObject({
      fromState: "in_qa_review",
      toState: "verifying_on_staging",
      triggerKind: "event",
      triggerRef: mergeCommitKey(REPO, PR),
      actorId: "merge",
      mode: "applied",
    });
    expect(move?.evidenceIds).toContain(merge?.id);
    expect(move?.evidenceIds).toContain(check?.id);
  });

  it("refuses when the guards fail before reading GitHub, and merges nothing", async () => {
    const t = await setup();
    await t.evidence(
      t.node.id,
      "ci_run",
      { conclusion: "failure", pr: PR, changedPaths: ["src/a.ts"] },
      { commitSha: HEAD },
    );
    const result = await t.merges().mergeOnPass(t.node.id, t.trigger);
    expect(result).toMatchObject({ outcome: "rejected", reason: "guard_failed" });
    expect(result.failedGuards).toEqual(
      expect.arrayContaining(["qa_verdict_independent_on_head", "ci_green_on_head"]),
    );
    expect(t.github.reads).toBe(0);
    expect(t.github.merges).toEqual([]);
    expect(await t.transitions(t.node.id)).toEqual([]);
    expect(await t.kinds("merge_check")).toEqual([]);
  });

  it.each([
    [false, /merge conflict/],
    [null, /has not worked out/],
  ])(
    "records GitHub's mergeable %s on the head and does not merge",
    async (mergeable, detail) => {
      const t = await setup();
      await t.passedOn(HEAD);
      t.github.setMergeable(REPO, PR, mergeable);
      const result = await t.merges().mergeOnPass(t.node.id, t.trigger);
      expect(result).toMatchObject({
        outcome: "rejected",
        failedGuards: ["no_merge_conflict_on_head"],
      });
      expect((await t.kinds("merge_check"))[0]?.payload).toEqual({ pr: PR, mergeable });
      expect(t.github.merges).toEqual([]);
      expect(await t.transitions(t.node.id)).toEqual([]);
      const report = await createLibrary(t.deps).checkTransition({
        nodeId: t.node.id,
        toState: "verifying_on_staging",
        trigger: t.trigger,
        actor: { kind: "runner", id: "test" },
      });
      expect(report.guardReport.find((c) => !c.pass)?.detail).toMatch(detail);
    },
  );

  it("does not merge a newer head GitHub reports that ingestion has not recorded yet", async () => {
    const t = await setup();
    await t.passedOn(HEAD);
    t.github.pushHead(REPO, PR, NEW);
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "rejected",
      reason: "head_not_recorded",
    });
    expect(t.github.merges).toEqual([]);
    expect(await t.kinds("merge_check")).toEqual([]);
  });

  it("is refused by GitHub when a commit lands after the check, and records nothing", async () => {
    const t = await setup();
    await t.passedOn(HEAD);
    // A push right after the runner read the mergeable state, before it merges.
    const racing: GitHub = {
      ...t.github,
      getMergeability: async (repo, number) => {
        const answer = await t.github.getMergeability(repo, number);
        t.github.pushHead(repo, number, NEW);
        return answer;
      },
      squashMerge: (repo, number, sha) => t.github.squashMerge(repo, number, sha),
    };
    const result = await t.merges(t.store, racing).mergeOnPass(t.node.id, t.trigger);
    expect(result).toMatchObject({
      outcome: "refused",
      reason: "merge_refused",
      mergeRefusal: "head_changed",
    });
    expect(t.github.merges).toEqual([]);
    expect(await t.kinds("merge_commit")).toEqual([]);
    expect(await t.transitions(t.node.id)).toEqual([]);
    expect(await t.state()).toBe("in_qa_review");
  });

  it("recovers a failure after the merge on the next pass, without merging or recording twice", async () => {
    const t = await setup();
    await t.passedOn(HEAD);
    // The move's write fails once, after GitHub merged.
    let failOnce = true;
    const flaky: Store = {
      ...t.store,
      transaction: (work) =>
        t.store.transaction((tx) =>
          work({
            ...tx,
            insertTransition: async (row) => {
              if (failOnce && row.toState === "verifying_on_staging") {
                failOnce = false;
                throw new Error("the database connection dropped");
              }
              return tx.insertTransition(row);
            },
          }),
        ),
    };
    await expect(t.merges(flaky).mergeOnPass(t.node.id, t.trigger)).rejects.toThrow(
      /connection dropped/,
    );
    expect(t.github.merges).toHaveLength(1);
    expect(await t.kinds("merge_commit")).toHaveLength(1);
    expect(await t.state()).toBe("in_qa_review");

    // The reconcile flow's merge pass finds the PR merged at the node's head.
    const [recovered] = await t.merges().mergeReady();
    expect(recovered?.result).toMatchObject({ outcome: "applied" });
    expect(await t.state()).toBe("verifying_on_staging");

    // Again, and the polling backstop's own record of the merge: nothing new.
    expect(await t.merges().mergeReady()).toEqual([]);
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "rejected",
      reason: "no_merge_move",
    });
    expect(t.github.merges).toHaveLength(1);
    expect(await t.kinds("merge_commit")).toHaveLength(1);
    expect(await t.transitions(t.node.id)).toHaveLength(1);
  });

  it("reports a node whose merge throws and goes on with the pass, so one unreachable PR stops nothing else", async () => {
    const t = await setup();
    await t.passedOn(HEAD);
    // A second item in QA review, with nothing recorded on it yet.
    const other = await t.addNode("in_qa_review", { ownerRole: "qa", track: "code" });
    // GitHub cannot be reached for the first item's PR: the real client's fetch throws.
    const unreachable: GitHub = {
      ...t.github,
      getPullRequest: async () => {
        throw new Error("fetch failed");
      },
    };
    const results = await t.merges(t.store, unreachable).mergeReady();
    expect(results).toHaveLength(2);
    expect(results).toContainEqual({
      nodeId: t.node.id,
      result: { outcome: "refused", reason: "merge_failed", failedGuards: [] },
    });
    expect(results.find((r) => r.nodeId === other.id)?.result).toMatchObject({
      outcome: "rejected",
      reason: "no_head",
    });
    expect(t.github.merges).toEqual([]);
    expect(await t.kinds("merge_commit")).toEqual([]);
    expect(await t.state()).toBe("in_qa_review");

    // The next pass, with GitHub answering again, merges it once.
    const next = await t.merges().mergeReady();
    expect(next.find((r) => r.nodeId === t.node.id)?.result).toMatchObject({
      outcome: "applied",
    });
    expect(t.github.merges).toHaveLength(1);
  });

  it("uses the merge commit GitHub ingestion already recorded, under the same key", async () => {
    const t = await setup();
    await t.passedOn(HEAD);
    // The runner checked and merged, then stopped; the webhook for the merge was ingested first.
    await t.merges().inspect(t.node.id);
    const merged = await t.github.squashMerge(REPO, PR, HEAD);
    if (!merged.merged) throw new Error("the fake refused the merge");
    const ingestedId = "70000000-0000-4000-8000-000000000001";
    await t.store.insertEvidenceOnce(
      {
        id: ingestedId,
        nodeId: t.node.id,
        runId: null,
        kind: "merge_commit",
        ref: mergeCommitKey(REPO, PR),
        commitSha: merged.mergeCommitSha,
        payload: { pr: PR },
        recordedBy: "github",
        recordedAt: t.clock.now(),
        supersedesId: null,
      },
      mergeCommitKey(REPO, PR),
    );

    const result = await t.merges().mergeOnPass(t.node.id, t.trigger);
    expect(result).toMatchObject({
      outcome: "applied",
      mergeCommitSha: merged.mergeCommitSha,
    });
    expect(t.github.merges).toHaveLength(1);
    expect((await t.kinds("merge_commit")).map((e) => e.id)).toEqual([ingestedId]);
    expect((await t.transitions(t.node.id))[0]?.evidenceIds).toContain(ingestedId);
  });

  it("does not complete a PR merged at a head the guards never read", async () => {
    const t = await setup();
    await t.passedOn(HEAD);
    t.github.pushHead(REPO, PR, NEW);
    t.github.merge(REPO, PR, "9".repeat(40));
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "rejected",
      reason: "merged_at_another_head",
    });
    expect(await t.kinds("merge_commit")).toEqual([]);
    expect(await t.state()).toBe("in_qa_review");
  });

  it("merges nothing in dry run and writes the move as a dry-run row once", async () => {
    const t = await setup({ dryRun: true });
    await t.passedOn(HEAD);
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "planned",
    });
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "noop",
      reason: "duplicate_trigger",
    });
    expect(t.github.merges).toEqual([]);
    expect(await t.transitions(t.node.id)).toMatchObject([
      { mode: "dry_run", triggerRef: "run:test" },
    ]);
    expect(await t.state()).toBe("in_qa_review");
  });

  it("is refused under the kill switch before anything is read", async () => {
    const t = await setup();
    await t.passedOn(HEAD);
    await t.setting("kill_switch", true);
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "refused",
      reason: "kill_switch",
    });
    expect(t.github.reads).toBe(0);
  });

  it("waits while the project is paused, and merges after", async () => {
    const t = await setup();
    await t.passedOn(HEAD);
    await t.setting("paused_projects", [t.node.projectId]);
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "refused",
      reason: "project_paused",
    });
    expect(await t.state()).toBe("in_qa_review");
    await t.setting("paused_projects", []);
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "applied",
    });
  });

  it("does not merge for a closed plan, and merges once it is open again", async () => {
    const closures: Closure[] = [];
    const t = await setup({ store: createMemoryStore(closures) });
    await t.passedOn(HEAD);
    closures.push({
      workId: t.node.id,
      projectId: null,
      mark: "wont_do",
      reason: "",
      at: t.clock.now(),
    });
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "refused",
      reason: "work_closed",
    });
    closures.pop();
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "applied",
    });
  });

  it("refuses at the QA round cap, and passes after two failed rounds (no double count)", async () => {
    const t = await setup();
    await t.passedOn(HEAD);
    await t.store.setCounter(t.node.id, "qa_round", 3, t.clock.now());
    const capped = await t.merges().mergeOnPass(t.node.id, t.trigger);
    expect(capped).toMatchObject({ outcome: "rejected", reason: "guard_failed" });
    expect(capped.failedGuards).toContain("qa_rounds_below_cap");
    expect(t.github.reads).toBe(0);
    await t.store.setCounter(t.node.id, "qa_round", 2, t.clock.now());
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "applied",
    });
  });
});

describe("a privileged-path PR (unit: M3.3, D-102)", () => {
  const MIGRATION = "db/migrations/0010_merge_check.sql";

  it("opens one gate request for its head and waits; Didi's approval for that head lets it merge", async () => {
    const t = await setup({ paths: ["src/a.ts", MIGRATION] });
    await t.passedOn(HEAD);

    const waiting = await t.merges().mergeOnPass(t.node.id, t.trigger);
    expect(waiting).toMatchObject({
      outcome: "rejected",
      reason: "waiting_for_privileged_path_approval",
      failedGuards: ["privileged_paths_approved"],
    });
    expect(t.github.merges).toEqual([]);
    const gate = await t.store.getGateRequest(waiting.gateRequestId as string);
    expect(gate).toMatchObject({
      kind: "privileged_path",
      owner: "didi",
      status: "open",
      topicKey: privilegedPathTopic(t.node.id),
      nodeId: t.node.id,
      payload: { commitSha: HEAD, repo: REPO, pr: PR, paths: [MIGRATION] },
    });
    // Asking again keeps the same request.
    expect((await t.merges().mergeOnPass(t.node.id, t.trigger)).gateRequestId).toBe(
      gate?.id,
    );

    // Didi approves on the approval page (D-200); the answer carries the guard's scope.
    const library = createLibrary(t.deps);
    const decision = await library.answerGateRequest(
      gate!.id,
      approvalDecision(gate!, {
        choice: "approve",
        words: "yes, merge the migration",
        approvers: ["anonymous"],
      }),
    );
    expect(decision.scope).toMatchObject({ kind: "privileged_path", commitSha: HEAD });

    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "applied",
    });
    expect(t.github.merges).toEqual([{ repo: REPO, number: PR, headSha: HEAD }]);
  });

  it("needs a fresh approval for a new commit, with a new request that names it", async () => {
    const t = await setup({ paths: [MIGRATION] });
    await t.passedOn(HEAD);
    const first = await t.merges().mergeOnPass(t.node.id, t.trigger);
    const gate = (await t.store.getGateRequest(first.gateRequestId as string))!;
    await createLibrary(t.deps).answerGateRequest(
      gate.id,
      approvalDecision(gate, { choice: "approve", words: "ok", approvers: [] }),
    );
    // A new commit lands before the merge; CI and QA pass again on it.
    t.github.pushHead(REPO, PR, NEW);
    await t.passedOn(NEW);

    const again = await t.merges().mergeOnPass(t.node.id, t.trigger);
    expect(again).toMatchObject({
      outcome: "rejected",
      reason: "waiting_for_privileged_path_approval",
    });
    expect(again.gateRequestId).not.toBe(gate.id);
    expect(
      (await t.store.getGateRequest(again.gateRequestId as string))?.payload,
    ).toMatchObject({ commitSha: NEW });
    expect(t.github.merges).toEqual([]);
  });

  it("opens no gate request in dry run", async () => {
    const t = await setup({ paths: [MIGRATION], dryRun: true });
    await t.passedOn(HEAD);
    const result = await t.merges().mergeOnPass(t.node.id, t.trigger);
    expect(result).toMatchObject({ outcome: "rejected", reason: "guard_failed" });
    expect(result.gateRequestId).toBeUndefined();
    expect(await t.store.listOpenGateRequests(t.node.projectId)).toEqual([]);
  });

  it("waits on the design track too (D-218)", async () => {
    const t = await setup({ track: "design", paths: [".github/workflows/deploy.yml"] });
    await t.passedOn(HEAD);
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "rejected",
      reason: "waiting_for_privileged_path_approval",
    });
    expect(t.github.merges).toEqual([]);
  });

  it("refuses a design PR when production is not protected (D-224)", async () => {
    const t = await setup({
      track: "design",
      paths: ["components/Button.tsx"],
      prodRequiresApproval: false,
    });
    await t.passedOn(HEAD);
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "rejected",
      reason: "guard_failed",
    });
    expect(t.github.merges).toEqual([]);
  });

  it("merges a design PR with no privileged path", async () => {
    const t = await setup({ track: "design", paths: ["components/Button.tsx"] });
    await t.passedOn(HEAD);
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "applied",
    });
  });
});

describe("option folders at the merge (unit: D-258, widened by D-550)", () => {
  const OPTIONS = "design/app/login/options";

  /** The runner's screenshot of option `a` and Didi's approval naming it. */
  async function approveOptionA(t: Awaited<ReturnType<typeof setup>>): Promise<void> {
    await t.evidence(
      t.node.id,
      "screenshot",
      {
        source: "option",
        option: "a",
        path: `${OPTIONS}/a`,
        file: "a.png",
        sha256: "0".repeat(64),
        width: 100,
        height: 100,
        regions: [],
      },
      { commitSha: NEW },
    );
    await t.store.insertDecision({
      id: "20000000-0000-4000-8000-000000000001",
      projectId: t.node.projectId,
      nodeId: t.node.id,
      kind: "approval",
      scope: { topicKey: visualApprovalTopic(t.node.id), option: "a" },
      textVerbatim: "",
      byActor: "didi",
      recordedAt: t.clock.now(),
    });
  }

  it("refuses a design PR that still carries an option folder, the approved option's included, merging nothing", async () => {
    for (const paths of [
      [`${OPTIONS}/a/index.html`, `${OPTIONS}/b/index.html`],
      [`${OPTIONS}/a/index.html`, "components/LoginForm.tsx"],
    ]) {
      const t = await setup({ track: "design", paths });
      await approveOptionA(t);
      await t.passedOn(HEAD);
      const result = await t.merges().mergeOnPass(t.node.id, t.trigger);
      // Refused before GitHub is read, so no merge check is recorded yet either.
      expect(result).toMatchObject({ outcome: "rejected", reason: "guard_failed" });
      expect(result.failedGuards).toContain("option_folders_removed");
      expect(t.github.merges).toEqual([]);
      expect(result.gateRequestId).toBeUndefined();
      // The existing fallback: the item stays In QA review with the missing condition named.
      expect(await t.state()).toBe("in_qa_review");
    }
  });

  it("merges a design PR that carries no option folder", async () => {
    const t = await setup({
      track: "design",
      paths: [
        "components/LoginForm.tsx",
        "screens/login/page.tsx",
        "design/BRIEF.md",
        "design/app/login/notes.md",
      ],
    });
    await approveOptionA(t);
    await t.passedOn(HEAD);
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "applied",
    });
  });

  describe("QA's report on such a PR takes QA's fail move (D-259)", () => {
    const LEFT = [
      `${OPTIONS}/a/index.html`,
      `${OPTIONS}/c/x.css`,
      `${OPTIONS}/b/p.html`,
    ];
    const counters = async (t: Awaited<ReturnType<typeof setup>>) => ({
      qaRound: await t.store.getCounter(t.node.id, "qa_round"),
      failure: await t.store.getCounter(t.node.id, "failure"),
    });
    async function reported() {
      const t = await setup({ track: "design", paths: LEFT });
      await approveOptionA(t);
      const qa = await t.passedOn(HEAD);
      return { t, qa, reports: createRunReports(t.deps) };
    }

    it("sends the item back to Finishing design, counted once for a repeated report", async () => {
      const { t, qa, reports } = await reported();
      const move = await reports.requestReportedMove(qa.id);
      expect(move).toMatchObject({
        requested: true,
        outcome: "applied",
        toState: "finishing_design",
      });
      expect(move.requested && move.failedGuards).toContain("option_folders_removed");
      expect(t.github.merges).toEqual([]);
      expect(await t.state()).toBe("finishing_design");
      expect(await counters(t)).toEqual({ qaRound: 1, failure: 1 });
      const [back] = await t.transitions(t.node.id);
      expect(back).toMatchObject({
        fromState: "in_qa_review",
        toState: "finishing_design",
        triggerKind: "bot_report",
        triggerRef: `run:${qa.id}`,
      });
      expect(await reports.requestReportedMove(qa.id)).toMatchObject({
        outcome: "noop",
        reason: "duplicate_trigger",
      });
      expect(await counters(t)).toEqual({ qaRound: 1, failure: 1 });
      expect(await t.transitions(t.node.id)).toHaveLength(1);
    });

    it("tells the Designer every option folder left, the approved one's included, sorted", async () => {
      const { t, qa, reports } = await reported();
      await reports.requestReportedMove(qa.id);
      const builders = createBuilderRuns(t.deps);
      expect(await builders.returnReason(t.node.id)).toEqual({
        kind: "option_folders_left",
        refused: "merge",
        commitSha: HEAD,
        folders: [`${OPTIONS}/a`, `${OPTIONS}/b`, `${OPTIONS}/c`],
        earlier: null,
      });
    });

    it("refuses the Designer's done report on the same head while the folders remain", async () => {
      const { t, qa, reports } = await reported();
      await reports.requestReportedMove(qa.id);
      t.advanceMinutes(10);
      const designer = await t.run(t.node.id, "designer", 0, {
        endedAt: t.clock.now(),
        outcome: "success",
      });
      const done = await reports.requestReportedMove(designer.id);
      expect(done).toMatchObject({ requested: true, outcome: "rejected" });
      expect(done.requested && done.failedGuards).toContain(
        "no_failed_qa_verdict_on_head",
      );
      expect(done.requested && done.failedGuards).toContain("option_folders_removed");
      expect(await t.state()).toBe("finishing_design");
      // The next fix round names the folders left, then the refused report, then the merge's
      // refusal that sent the item back (D-550, O-184).
      const folders = [`${OPTIONS}/a`, `${OPTIONS}/b`, `${OPTIONS}/c`];
      expect(await createBuilderRuns(t.deps).returnReason(t.node.id)).toEqual({
        kind: "option_folders_left",
        refused: "report",
        commitSha: HEAD,
        folders,
        earlier: {
          kind: "report_refused",
          failedGuards: expect.arrayContaining([
            "no_failed_qa_verdict_on_head",
            "option_folders_removed",
          ]),
          commitSha: HEAD,
          earlier: {
            kind: "option_folders_left",
            refused: "merge",
            commitSha: HEAD,
            folders,
            earlier: null,
          },
        },
      });
    });

    it("sends the round that reaches the cap to the Council, counted once", async () => {
      const t = await setup({ track: "design", paths: LEFT });
      await t.store.setCounter(t.node.id, "qa_round", 2, t.clock.now());
      await t.store.setCounter(t.node.id, "failure", 2, t.clock.now());
      const qa = await t.passedOn(HEAD);
      const reports = createRunReports(t.deps);
      expect(await reports.requestReportedMove(qa.id)).toMatchObject({
        outcome: "rejected",
        escalation: { outcome: "applied", toState: "escalated_to_council" },
      });
      expect(await t.state()).toBe("escalated_to_council");
      expect(await counters(t)).toEqual({ qaRound: 3, failure: 3 });
      await reports.requestReportedMove(qa.id);
      expect(await counters(t)).toEqual({ qaRound: 3, failure: 3 });
    });

    it("leaves the item In QA review when the check fails closed for missing data", async () => {
      // The head's changed paths are not recorded: nothing for the Designer to fix.
      const t = await setup({ track: "design", paths: LEFT });
      const qa = await t.passedOn(HEAD);
      await t.evidence(
        t.node.id,
        "ci_run",
        { conclusion: "success", pr: PR },
        {
          commitSha: HEAD,
        },
      );
      const move = await createRunReports(t.deps).requestReportedMove(qa.id);
      expect(move).toMatchObject({ outcome: "rejected" });
      expect(move.requested && move.failedGuards).toEqual(
        expect.arrayContaining(["option_folders_removed", "qa_failed_with_findings"]),
      );
      expect(await t.state()).toBe("in_qa_review");
      expect(await counters(t)).toEqual({ qaRound: 0, failure: 0 });
    });

    it("leaves the code track alone: QA's pass with option-like paths merges", async () => {
      const t = await setup({ paths: LEFT });
      const qa = await t.passedOn(HEAD);
      expect(await createRunReports(t.deps).requestReportedMove(qa.id)).toMatchObject({
        outcome: "applied",
        toState: "verifying_on_staging",
      });
      expect(await counters(t)).toEqual({ qaRound: 0, failure: 0 });
    });
  });

  it("leaves the code track's merge unchanged: option-like paths do not stop it", async () => {
    const t = await setup({ paths: [`${OPTIONS}/b/index.html`, "src/a.ts"] });
    await t.passedOn(HEAD);
    expect(await t.merges().mergeOnPass(t.node.id, t.trigger)).toMatchObject({
      outcome: "applied",
      failedGuards: [],
    });
  });
});

describe("QA's pass report leads to the merge (unit: src/core/run-reports.ts, M3.3)", () => {
  it("merges and moves the item when the run that reported is QA's pass", async () => {
    const t = await setup();
    const qa = await t.passedOn(HEAD);
    const move = await createRunReports(t.deps).requestReportedMove(qa.id);
    expect(move).toMatchObject({
      requested: true,
      outcome: "applied",
      toState: "verifying_on_staging",
    });
    expect(move.requested && move.mergeCommitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(await t.state()).toBe("verifying_on_staging");
    expect(t.github.merges).toHaveLength(1);
    // The run-end flow run again asks for nothing: the node moved since the run started.
    expect(await createRunReports(t.deps).requestReportedMove(qa.id)).toEqual({
      requested: false,
      reason: "state_changed",
    });
    expect(t.github.merges).toHaveLength(1);
  });

  it("keeps the gate request on the result when a pass waits for Didi", async () => {
    const t = await setup({ paths: ["docs/privacy/data-map.yml"] });
    const qa = await t.passedOn(HEAD);
    const move = await createRunReports(t.deps).requestReportedMove(qa.id);
    expect(move).toMatchObject({ requested: true, outcome: "rejected" });
    expect(move.requested && move.gateRequestId).toBeTruthy();
    expect(await t.state()).toBe("in_qa_review");
  });
});

describe("the reconcile pass and the merge (unit: src/core/reconcile.ts, dry run)", () => {
  it("plans the merge move as a dry-run row and records the mergeable state, merging nothing", async () => {
    const t = await setup({ dryRun: true });
    await t.passedOn(HEAD);
    const report = await reconcile(t.deps);
    expect(report.advances.filter((a) => a.nodeId === t.node.id)).toEqual([]);
    expect(report.merges).toMatchObject([
      { nodeId: t.node.id, toState: "verifying_on_staging", outcome: "planned" },
    ]);
    expect(await t.kinds("merge_check")).toHaveLength(1);
    expect(t.github.merges).toEqual([]);
    expect(await t.state()).toBe("in_qa_review");
  });

  it("names the failed guards of an item QA has not passed, and writes no row", async () => {
    const t = await setup({ dryRun: true });
    const report = await reconcile(t.deps);
    expect(report.merges).toMatchObject([{ nodeId: t.node.id, outcome: "rejected" }]);
    expect(await t.transitions(t.node.id)).toEqual([]);
  });
});

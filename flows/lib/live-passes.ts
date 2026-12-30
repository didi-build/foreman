// What the reconcile flow does with `dry_run` off, after the pass (src/core/reconcile.ts) has
// polled GitHub and planned steps 2 to 4 with the same code as in dry run (O-103). The kill
// switch stops the pass before any of this, and then only the cancel pass runs
// (./cancel-runs.ts, D-202). In live mode, in this order:
//
// 1. Release, dispatch and advance from evidence, the steps 2 to 4 of architecture section 2.5:
//    the moves and runs the plan found due (./reconcile-steps.ts). A released item's first run
//    starts at once, QA's run starts on an item in review that has none on its head (N-80,
//    O-104), and QA's run starts once an item advances into review.
// 2. The merge pass merges what QA passed and recovers a merge whose move was not written (M3.3,
//    O-31): the rest of step 4.
// 3. The merged-change pass asks the Council whether each open item that touches the same design
//    feature folder as a merged item is still needed (D-308 (3), src/core/still-needed.ts), once
//    per pair, before the Council pass starts the runs.
// 4. The staging deploy backstop (D-353, O-116, src/core/staging-deploy.ts): for each project
//    with an item in Verifying on staging and no deploy recorded for its merge commit, the newest
//    successful CI build on main is deployed when its commit covers one, recorded and checked. Then
//    the staging pass checks each merged item on staging and recovers its moves, its escalation
//    and its dependents' release (M3.4, O-37): the staging part of step 4. It reports the items
//    that have waited past `staging_deploy_attention_after_minutes` with no deploy recorded
//    (D-225, O-40), and each item a node's Done frees gets its first run at once (D-329).
// 5. The escalation pass takes each escalated item on once the Council or Didi has answered (M3.5,
//    src/core/escalations.ts): back where it was escalated from with the counters reset, or on to
//    Didi with a gate request. An item back in a ready state gets its first run at once.
// 6. The follow-up pass opens the follow-up Council question on each reversal whose gate request
//    Didi has answered (D-234, ./council-runs.ts).
//    Then the deploy check pass files an idea for each project on Foreman's own cluster whose
//    newest Platform apply left a service not started (D-655, src/core/deploy-check.ts), so the
//    Council pass plans it in the same pass.
// 7. The Council pass starts a Council run for each open question that has none, or sends a
//    question whose runs gave no usable answer to Didi (D-228, D-229, ./council-runs.ts).
// 8. The redo pass sends each stale item whose Council redo stands back to the start of its
//    track, cancelling its runs first (D-231), or opens a merged item's rework item (D-233); the
//    item back at the start, or the rework item, gets its first run at once.
// 9. The cancel pass opens Didi's request to confirm each Council stop on a plan Didi approved,
//    cancels each work item a cancel stands on once no run is active on it, and then moves the
//    idea to Rejected (D-308, ./council-runs.ts).
// 10. The close pass starts the close-only run of each cancelled item's pull request that has had
//    none, which a refused start, or a pass cut short, left due (D-318, ./close-runs.ts).
// 11. The plan approval pass, for each idea in Submitted or Council planning with a plan from the
//    planning chat, opens Didi's plan-approval request for the latest plan, or takes the move
//    Didi's answer calls for (D-266, src/core/plans.ts), so an idea Didi approved goes on to Triage
//    in the same pass.
// 12. The Triage pass takes each idea in Plan accepted to Triage and gives each idea in Triage its
//    run, its re-run, or the Council after two runs with no usable answer (M3.6,
//    ./triage-runs.ts).
// 13. The hold release pass clears the hold flag of each held item whose release request Didi
//    approved, when the approval step could not (a switch held it, or it was cut short; D-269,
//    src/core/hold-release.ts), and the released item gets its first run at once. Then the
//    documentation site pass (`docsSitePass`) adds to the trusted list each host whose site
//    request Didi approved, when the approval step could not, once (ADR 0119 slice 4c,
//    src/core/docs-sites.ts).
// 14. The option capture pass captures each design item's exploration options once CI has
//    rendered them at its PR head, opens Didi's visual-approval request and asks again for the
//    Designer report's move into Waiting for Didi (O-88, ./option-capture.ts). Then the visual
//    answer pass takes each design item's move on Didi's answer to its visual approval, when the
//    answer step could not (a switch held it, or it was cut short; D-501,
//    src/core/visual-answers.ts): into Finishing design on Approve, or back to In design
//    exploration on Request changes or Reject, whose next run (the finishing run, or the fix
//    round) the builder runs pass then starts. Then the screen lock backstop records the
//    pixel-exact check of the approved screens at the head of each design item in a state whose
//    move reads `visual_comparison` (Finishing design and In QA review) with none yet; it does
//    nothing for an item whose approved option has no screens (ADR 0120 slices 4 and 5b, D-546,
//    D-550, ./screen-locks.ts). A result it records is shown on the pull request; a refusal is
//    not, since the ingest flow showed it (ADR 0121, D-557). Then each builder's done report made
//    while CI was still pending on its head is asked again now CI has a result (D-506,
//    ./builder-runs.ts): its move on a green head, or on a red one its counted refusal and the
//    fix round.
// 15. Last, the builder runs pass starts the fix round of each item a failed QA round, a staging
//    check, a refused done report or an answered escalation sent back, the next step's run of each
//    item a forward move handed on (Didi's approval into Finishing design; D-502), resumes a
//    builder run queued after `usage_exhausted` (O-41, O-43), and starts again a builder run that
//    ended `fail`, `timeout` or `cancelled`, the first two counted first (D-413, O-142), so a run
//    the kill switch cancelled starts again on the first pass after the switch is off. It runs
//    after the staging and escalation passes, so an escalation that pass recovers is taken first,
//    and after step 1, whose dispatch already started what the plan found due, so it finds those
//    runs active and starts nothing twice.
// 16. In both modes, unless the kill switch stopped the pass, the backstop of `BOOTSTRAP_TOKEN`'s
//    access (D-358 lock (2), O-114, src/core/bootstrap-access.ts): each repository on the secret's
//    list outside its setup window is removed, and in dry run reported as one it would remove.
// In dry run the staging deploy backstop of step 4 reports what it would deploy, and does nothing
// else; under the kill switch it does not run.
// The stall check and the clean-up candidates (steps 5 and 6) are the pass's own reports, in both
// modes. In dry run none of steps 1 to 15 runs: the result carries the cancel step's report of
// what it would do instead. Everything here runs inside the reconcile flow's one Windmill run
// (D-164).
import { createQuestionAlerts, type QuestionAlertStep } from "../../src/core/alerts.ts";
import {
  ACCESS_LIST_UNREADABLE,
  bootstrapAccessPass,
  type BootstrapAccessPass,
} from "../../src/core/bootstrap-access.ts";
import {
  createDeployChecks,
  type DeployCheckStep,
} from "../../src/core/deploy-check.ts";
import { createDocsSites, type DocsSiteAdd } from "../../src/core/docs-sites.ts";
import { createEscalations, type EscalationStep } from "../../src/core/escalations.ts";
import {
  createHoldReleases,
  type HoldReleaseStep,
} from "../../src/core/hold-release.ts";
import { createMerges, type MergeResult } from "../../src/core/merge.ts";
import {
  createStillNeeded,
  type StillNeededOpen,
} from "../../src/core/still-needed.ts";
import type { ReconcileReport } from "../../src/core/reconcile.ts";
import {
  createStaging,
  type StagingDeployWait,
  type StagingResult,
} from "../../src/core/staging.ts";
import type { StagingBackstopStep } from "../../src/core/staging-deploy.ts";
import { stagingDeploysOf } from "./staging-deploys.ts";
import {
  startBuilderRuns,
  waitingReportPass,
  type BuilderRunStart,
  type WaitingReportStep,
} from "./builder-runs.ts";
import {
  firstRunsAfterStaging,
  startReadyRuns,
  type ReadyRunStart,
} from "./ready-runs.ts";
import {
  runReconcileSteps,
  type AdvanceStep,
  type DispatchStep,
  type ReleaseStep,
} from "./reconcile-steps.ts";
import { optionCapturePass, type OptionCapturePassStep } from "./option-capture.ts";
import { screenLockPass, type ScreenLockPassStep } from "./screen-locks.ts";
import {
  createVisualAnswers,
  type VisualAnswerStep,
} from "../../src/core/visual-answers.ts";
import { takeAppAnswers, type AppAnswerStep } from "./app-answers.ts";
import type { ProjectTapStep } from "../../src/core/project-taps.ts";
import { takeProjectTaps } from "./project-taps.ts";
import { takeThreadBuilds, type ThreadBuildStep } from "./thread-builds.ts";
import { triagePass, type TriagePassStep } from "./triage-runs.ts";
import { createPlanApprovals, type PlanApprovalStep } from "../../src/core/plans.ts";
import type { FlowDeps } from "./compose.ts";
import type { FollowUpStep } from "../../src/core/council.ts";
import type { CancelStep } from "../../src/core/cancel.ts";
import type { CloseRunStart } from "../../src/core/pr-close.ts";
import { closePass } from "./close-runs.ts";
import {
  councilPass,
  cancelPass,
  followUpPass,
  redoPass,
  type CouncilPassStep,
  type RedoPassStep,
} from "./council-runs.ts";

export interface LivePasses {
  /** Step 2: each release the plan found due, its move, and the released item's first run. */
  released: ReleaseStep[] | null;
  /** Step 3: each first run the plan admitted and what its start did, or admission's refusal. */
  dispatched: DispatchStep[] | null;
  /** Step 4: each advance the plan found due, its move, and QA's run on the head. */
  advanced: AdvanceStep[] | null;
  /**
   * The first runs the staging, escalation and hold release passes started for the items they
   * made ready (D-329); the redo pass's are in `redos`.
   */
  firstRuns: ReadyRunStart[] | null;
  merged: { nodeId: string; result: MergeResult }[] | null;
  /**
   * Step 4's staging deploy backstop (O-116): what it deployed for each project with an item
   * waiting for a deploy, or in dry run what it would deploy. Null under the kill switch.
   */
  stagingDeploys: StagingBackstopStep[] | null;
  verified: StagingResult[] | null;
  /** Items in Verifying on staging past the wait setting with no deploy, for the attention list. */
  stagingWaits: StagingDeployWait[] | null;
  /** What the escalation pass did for each escalated item (M3.5). */
  escalations: EscalationStep[] | null;
  /** The follow-up Council questions opened after Didi's answers to reversals (D-234). */
  followUps: FollowUpStep[] | null;
  /** The ideas filed for services that did not start after a deploy (D-655). */
  deployChecks: DeployCheckStep[] | null;
  /** What the Council pass did for each open Council question (D-228, D-229). */
  councilRuns: CouncilPassStep[] | null;
  /** What the redo pass did for each stale item with a Council redo standing (D-231). */
  redos: RedoPassStep[] | null;
  /** The "is this still needed?" questions the merged-change pass opened (D-308 (3)). */
  stillNeeded: StillNeededOpen[] | null;
  /**
   * What the cancel pass did for each cancel and Council stop (D-308); in dry run, what it would
   * do, from the dry-run pass.
   */
  cancels: CancelStep[] | null;
  /** The close runs the close pass started for cancelled items' pull requests (D-318). */
  closes: CloseRunStart[] | null;
  /** What was done with each answer from the app that no flow had taken (ADR 0131). */
  appAnswers: AppAnswerStep[] | null;
  /** What was done with each tap on "Build it" that no flow had taken (ADR 0129). */
  threadBuilds: ThreadBuildStep[] | null;
  /** The new projects Didi tapped in the app (ADR 0139). */
  projectTaps: ProjectTapStep[] | null;
  /** What the plan approval pass did for each idea with a plan from the planning chat (D-266). */
  plans: PlanApprovalStep[] | null;
  /** What the Triage pass did for each idea in Plan accepted or Triage (M3.6). */
  triage: TriagePassStep[] | null;
  /** What the hold release pass did for each held item with an answered release request (D-269). */
  holdReleases: HoldReleaseStep[] | null;
  /**
   * What the documentation site pass did for each site request Didi approved whose host is not
   * added yet (ADR 0119 slice 4c).
   */
  docsSites: DocsSiteAdd[] | null;
  /** What the option capture pass did for each design item in exploration (O-88). */
  optionCaptures: OptionCapturePassStep[] | null;
  /**
   * What the visual answer pass did for each design item in a state with a move on Didi's visual
   * answer (D-501).
   */
  visualAnswers: VisualAnswerStep[] | null;
  /**
   * What the screen lock backstop did for each design item in a state whose move reads
   * `visual_comparison` (ADR 0120 slice 4, D-546).
   */
  screenLocks: ScreenLockPassStep[] | null;
  /**
   * The done reports a builder made while CI was pending, asked again now CI has a result (D-506):
   * the backstop for the ingest flow's step.
   */
  waitingReports: WaitingReportStep[] | null;
  /** The builder runs due with no move, and what their dispatch did. */
  builderRuns: BuilderRunStart[] | null;
  /**
   * Step 16, in both modes: the repositories kept on `BOOTSTRAP_TOKEN`'s list and those removed,
   * or in dry run those it would remove (O-114). Null under the kill switch.
   */
  bootstrapAccess: BootstrapAccessPass | null;
  /**
   * Last, in live mode: the push alert for blocking questions for Didi not alerted yet (ADR 0124,
   * D-570). Null in dry run and under the kill switch.
   */
  alerts: QuestionAlertStep | null;
  /** Settings the passes needed and could not read. */
  problems: string[];
}

/**
 * The documentation site pass (ADR 0119 slice 4c): each site request whose latest answer is
 * Didi's Approve and whose host is not added yet gets its add, which checks it all again under
 * the list's lock, so a host is added once. An Approve recorded while a switch was on is added
 * here once both are off. Empty when nothing is due.
 */
export async function docsSitePass(deps: FlowDeps): Promise<DocsSiteAdd[]> {
  const sites = createDocsSites(deps);
  const added: DocsSiteAdd[] = [];
  for (const request of await sites.pending()) added.push(await sites.add(request));
  return added;
}

/**
 * The visual answer pass (D-501): each design item in a state with a move on Didi's visual answer
 * takes the move the answer calls for, once. An answer recorded while a switch was on, or whose
 * step was cut short, is acted on here once both are off. Items with no answer yet only wait.
 */
export async function visualAnswerPass(deps: FlowDeps): Promise<VisualAnswerStep[]> {
  const answers = createVisualAnswers(deps);
  const steps: VisualAnswerStep[] = [];
  for (const nodeId of await answers.pending()) steps.push(await answers.step(nodeId));
  return steps;
}

/** Step 16, unless the kill switch stopped the pass; a list it cannot read is a problem. */
async function accessBackstop(
  deps: FlowDeps,
  stopped: ReconcileReport["stopped"],
): Promise<{ bootstrapAccess: BootstrapAccessPass | null; problems: string[] }> {
  const pass = stopped === null ? await bootstrapAccessPass(deps) : null;
  return {
    bootstrapAccess: pass,
    problems: pass?.problem ? [ACCESS_LIST_UNREADABLE] : [],
  };
}

export async function runLivePasses(
  deps: FlowDeps,
  report: Pick<
    ReconcileReport,
    "mode" | "stopped" | "cancels" | "releases" | "dispatches" | "advances"
  >,
): Promise<LivePasses> {
  const { stopped, cancels: wouldStop } = report;
  if (stopped !== null || report.mode !== "live") {
    // In dry run the deploy backstop only says what it would deploy.
    const stagingDeploys =
      stopped === null ? await stagingDeploysOf(deps).backstop() : null;
    const access = await accessBackstop(deps, stopped);
    return {
      released: null,
      dispatched: null,
      advanced: null,
      firstRuns: null,
      merged: null,
      stagingDeploys,
      verified: null,
      stagingWaits: null,
      escalations: null,
      followUps: null,
      deployChecks: null,
      councilRuns: null,
      redos: null,
      stillNeeded: null,
      // In dry run, what the cancel step would do (D-308); nothing under the kill switch.
      cancels: stopped === null ? wouldStop : null,
      closes: null,
      appAnswers: null,
      threadBuilds: null,
      projectTaps: null,
      plans: null,
      triage: null,
      holdReleases: null,
      docsSites: null,
      optionCaptures: null,
      visualAnswers: null,
      screenLocks: null,
      waitingReports: null,
      builderRuns: null,
      alerts: null,
      ...access,
    };
  }
  const steps = await runReconcileSteps(deps, report);
  const merged = await createMerges(deps).mergeReady();
  const stillNeeded = await createStillNeeded(deps).mergedChangePass();
  const stagingDeploys = await stagingDeploysOf(deps).backstop();
  const deployChecks = stagingDeploys.flatMap((s) => s.deploy?.verified ?? []);
  const staging = createStaging({ ...deps, checker: deps.stagingChecker });
  const verified = await staging.verifyReady();
  const { waits, problem } = await staging.deployWaits(verified);
  // A cluster-target item the merge pass moved to Done at merge frees its items too (D-449).
  const doneAtMerge = merged.flatMap((m) =>
    m.result.doneAtMerge ? [m.result.doneAtMerge] : [],
  );
  const firstRuns = await firstRunsAfterStaging(deps, [
    ...deployChecks,
    ...verified,
    ...doneAtMerge,
  ]);
  const escalations = await createEscalations(deps).resolveAll();
  firstRuns.push(
    ...(await startReadyRuns(
      deps,
      escalations.filter((e) => e.step === "returned").map((e) => e.nodeId),
    )),
  );
  const followUps = await followUpPass(deps);
  const servicesDown = await createDeployChecks(deps).pass();
  const councilRuns = await councilPass(deps);
  const redos = await redoPass(deps);
  const cancels = await cancelPass(deps);
  const closes = await closePass(deps);
  // Before the plan approval pass, which sees the ideas this makes.
  const appAnswers = await takeAppAnswers(deps);
  const threadBuilds = (await takeThreadBuilds(deps)).builds;
  const planApprovals = createPlanApprovals(deps);
  const plans: PlanApprovalStep[] = [];
  for (const ideaId of await planApprovals.pending()) {
    plans.push(await planApprovals.step(ideaId));
  }
  const triage = await triagePass(deps);
  const releases = createHoldReleases(deps);
  const holdReleases: HoldReleaseStep[] = [];
  for (const nodeId of await releases.pending()) {
    holdReleases.push(await releases.release(nodeId));
  }
  firstRuns.push(
    ...(await startReadyRuns(
      deps,
      holdReleases.filter((h) => h.step === "released").map((h) => h.nodeId),
    )),
  );
  const docsSites = await docsSitePass(deps);
  const optionCaptures = await optionCapturePass(deps);
  const visualAnswers = await visualAnswerPass(deps);
  const screenLocks = await screenLockPass(deps, "backstop");
  const waitingReports = await waitingReportPass(deps);
  const builderRuns = await startBuilderRuns(deps);
  const access = await accessBackstop(deps, stopped);
  const projectTaps = await takeProjectTaps(deps);
  // Last, so the alert counts every question the passes above opened (ADR 0124).
  const alerts = await createQuestionAlerts({ ...deps, ...deps.alerts }).pass();
  return {
    released: steps.releases,
    dispatched: steps.dispatches,
    advanced: steps.advances,
    firstRuns,
    merged,
    stagingDeploys,
    verified,
    stagingWaits: waits,
    escalations,
    followUps,
    deployChecks: servicesDown,
    councilRuns,
    redos,
    stillNeeded,
    cancels,
    closes,
    appAnswers,
    threadBuilds,
    projectTaps,
    plans,
    triage,
    holdReleases,
    docsSites,
    optionCaptures,
    visualAnswers,
    screenLocks,
    waitingReports,
    builderRuns,
    bootstrapAccess: access.bootstrapAccess,
    alerts,
    problems: [
      ...(problem ? [problem] : []),
      ...access.problems,
      ...servicesDown
        .filter((s) => s.step === "unreadable")
        .map((s) => `whether ${s.slug}'s last deploy came up could not be read`),
      ...(alerts.outcome === "not_sent"
        ? [`the push alert was not sent: ${alerts.problem}`]
        : []),
    ],
  };
}

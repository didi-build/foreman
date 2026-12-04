// Guards on escalation: when to escalate, and the Council's and Didi's answers (ADR 0105, D-177).
// Topic key convention: the question for Didi about a node is `escalation:<node id>`.
import type { GuardCheck, GuardContext } from "../contracts.ts";
import type { CurrentDecision, Json } from "../store.ts";
import {
  headCommit,
  latest,
  onCommit,
  readAgentReport,
  readQaVerdict,
  readVisualComparison,
  result,
} from "./evidence.ts";
import { failedVisualComparison, unpickedOptionsLeft } from "./review.ts";
import { STAGING_CHECK_ATTEMPTS, stagingNoResults } from "./staging.ts";

export const escalationTopic = (nodeId: string): string => `escalation:${nodeId}`;

const scopeOf = (decision: CurrentDecision): { [key: string]: Json } =>
  typeof decision.scope === "object" &&
  decision.scope !== null &&
  !Array.isArray(decision.scope)
    ? decision.scope
    : {};

/** Recorded since the node entered its current state. */
const sinceState = (ctx: GuardContext, at: Date): boolean =>
  at.getTime() >= ctx.node.stateSince.getTime();

async function numberSetting(ctx: GuardContext, key: string): Promise<number | null> {
  const value = (await ctx.store.getSetting(key))?.value;
  return typeof value === "number" ? value : null;
}

/**
 * The failed QA verdict on the head, recorded in the current state, when its round is the one
 * that reaches the cap (or a visual comparison that differs, D-252, or a QA report on a PR that
 * still carries unpicked option folders, D-259, in the current state): this round is
 * `qa_round + 1`, as for `not_third_failed_round`, which refuses the fail move for the same round. Null otherwise. The runner counts that round with the
 * escalation (src/core/run-reports.ts).
 */
async function cappedFailedRound(
  ctx: GuardContext,
  roundCap: number | null,
): Promise<{ id: string; round: number } | null> {
  if (roundCap === null) return null;
  const round = (await ctx.store.getCounter(ctx.node.id, "qa_round")) + 1;
  if (round < roundCap) return null;
  const head = await headCommit(ctx);
  if (!head) return null;
  const verdict = latest(await onCommit(ctx, "qa_verdict", head.sha));
  const payload = verdict ? readQaVerdict(verdict.payload) : null;
  if (
    verdict &&
    sinceState(ctx, verdict.recordedAt) &&
    payload?.verdict === "fail" &&
    payload.findings.length > 0
  ) {
    return { id: verdict.id, round };
  }
  // D-252: a visual comparison that differs is a failed round too.
  const visual = await failedVisualComparison(ctx, head.sha);
  const row = visual
    ? (await onCommit(ctx, "visual_comparison", head.sha)).find(
        (e) => e.id === visual.id,
      )
    : undefined;
  if (visual && row && sinceState(ctx, row.recordedAt)) return { id: visual.id, round };
  // D-259: so is a QA report, in the current state, on a PR that still carries unpicked option
  // folders. The folders are read from the head, so the report's time is what places the round.
  const left = await unpickedOptionsLeft(ctx, head);
  return left && sinceState(ctx, left.reportedAt) ? { id: left.id, round } : null;
}

/** How many `cannot_tell` visual comparisons on one head escalate the item (D-252). */
export const VISUAL_CANNOT_TELL_ATTEMPTS = 2;

/**
 * The `visual_comparison` rows on the head, recorded in the current state, that say
 * `cannot_tell` (D-252): the first gets one more run on the same head, and the second escalates.
 */
export async function visualCannotTellOnHead(
  ctx: GuardContext,
): Promise<{ headSha: string | null; ids: string[] }> {
  const head = await headCommit(ctx);
  if (!head || ctx.node.track !== "design") return { headSha: null, ids: [] };
  const rows = (await onCommit(ctx, "visual_comparison", head.sha)).filter(
    (e) =>
      sinceState(ctx, e.recordedAt) &&
      readVisualComparison(e.payload)?.outcome === "cannot_tell",
  );
  return { headSha: head.sha, ids: rows.map((e) => e.id) };
}

/**
 * The failure counter or the QA round count reached its limit, QA failed the round that reaches
 * the cap in the current state (a fail verdict, a visual comparison that differs, or a QA report
 * on a PR that still carries unpicked option folders), a run ended over budget in the current
 * state (D-518), the staging check ended without a result on its first try and its one re-dispatch in the current state (M3.4), the visual comparison said `cannot_tell`
 * twice on the head in the current state (D-252), or a bot asked to escalate with a written
 * reason in the current state.
 */
export async function escalationTriggerMet(ctx: GuardContext): Promise<GuardCheck> {
  const reasons: string[] = [];
  const ids: string[] = [];
  const failureThreshold = await numberSetting(ctx, "failure_threshold");
  const failures = await ctx.store.getCounter(ctx.node.id, "failure");
  if (failureThreshold !== null && failures >= failureThreshold) {
    reasons.push(`${failures} failures`);
  }
  const roundCap = await numberSetting(ctx, "qa_round_cap");
  const rounds = await ctx.store.getCounter(ctx.node.id, "qa_round");
  if (roundCap !== null && rounds >= roundCap)
    reasons.push(`${rounds} failed QA rounds`);
  const capped = await cappedFailedRound(ctx, roundCap);
  if (capped) {
    reasons.push(
      `QA failed round ${capped.round}, which reaches the cap of ${roundCap}`,
    );
    ids.push(capped.id);
  }
  // Placed by its end, not its start: the run that moved the item into this state started a
  // moment before the move (D-518).
  const overBudget = (await ctx.store.listRuns({ nodeId: ctx.node.id })).filter(
    (r) =>
      r.outcome === "budget_exceeded" &&
      r.endedAt !== null &&
      sinceState(ctx, r.endedAt),
  );
  if (overBudget.length > 0) reasons.push("a run went over budget");
  const noResults = await stagingNoResults(ctx);
  if (noResults.rows.length >= STAGING_CHECK_ATTEMPTS) {
    reasons.push(
      `the staging check ended without a result ${noResults.rows.length} times for merge ${noResults.mergeSha}`,
    );
    ids.push(...noResults.rows.map((e) => e.id));
  }
  const unsure = await visualCannotTellOnHead(ctx);
  if (unsure.ids.length >= VISUAL_CANNOT_TELL_ATTEMPTS) {
    reasons.push(
      `the visual comparison could not tell ${unsure.ids.length} times on head ${unsure.headSha}`,
    );
    ids.push(...unsure.ids);
  }
  for (const report of await ctx.store.listEvidence({
    nodeId: ctx.node.id,
    kind: "agent_report",
  })) {
    if (!sinceState(ctx, report.recordedAt)) continue;
    const payload = readAgentReport(report.payload);
    if (payload?.escalate === true && (payload.reason ?? "").trim() !== "") {
      reasons.push(`a bot asked: ${payload.reason}`);
      ids.push(report.id);
    }
  }
  if (reasons.length === 0)
    return result("escalation_trigger_met", false, [], "no escalation trigger");
  return result("escalation_trigger_met", true, ids, reasons.join("; "));
}

/** The Council's `scope.outcome` when it says it cannot resolve the item (M3.5). */
export const COUNCIL_CANNOT_RESOLVE = "cannot_resolve";

/**
 * The node's latest active Council decision since it entered its current state, if any. A
 * decision whose `scope.topicKey` names another question (a reversal's, `decision-reversed:<id>`,
 * recorded on this node by the Council's run, D-228) is not this escalation's answer.
 */
export async function latestCouncilDecision(
  ctx: GuardContext,
): Promise<CurrentDecision | undefined> {
  const topic = escalationTopic(ctx.node.id);
  return latest(
    (await ctx.store.listDecisionsForNode(ctx.node.id)).filter((d) => {
      const decisionTopic = scopeOf(d).topicKey;
      return (
        d.status === "active" &&
        d.kind === "council_decision" &&
        (decisionTopic === undefined || decisionTopic === topic) &&
        sinceState(ctx, d.recordedAt)
      );
    }),
  );
}

/** Didi's latest active decision on the node's escalation topic since it entered its state. */
export async function latestDidiAnswer(
  ctx: GuardContext,
): Promise<CurrentDecision | undefined> {
  const topic = escalationTopic(ctx.node.id);
  return latest(
    (await ctx.store.listDecisionsForNode(ctx.node.id)).filter(
      (d) =>
        d.status === "active" &&
        d.byActor === "didi" &&
        scopeOf(d).topicKey === topic &&
        sinceState(ctx, d.recordedAt),
    ),
  );
}

/**
 * The Council recorded a decision for this escalation that resolves it: it does not say it cannot
 * resolve the item (`scope.outcome` `cannot_resolve`, M3.5), and it states it changes no product
 * direction and passes no gate (both flags present and false). Otherwise it goes to Didi.
 */
export async function councilDecisionRecorded(ctx: GuardContext): Promise<GuardCheck> {
  const name = "council_decision_recorded";
  const decision = await latestCouncilDecision(ctx);
  if (!decision)
    return result(name, false, [], "no Council decision since the escalation");
  const scope = scopeOf(decision);
  if (scope.outcome === COUNCIL_CANNOT_RESOLVE) {
    return result(
      name,
      false,
      [],
      "the Council says it cannot resolve the item: it goes to Didi",
    );
  }
  if (scope.changesProductDirection !== false || scope.passesGate !== false) {
    return result(
      name,
      false,
      [],
      "the decision does not state it keeps product direction and gates: it goes to Didi",
    );
  }
  return result(name, true, [], `Council decision ${decision.id}`);
}

/** The question for Didi is an open gate request owned by Didi, with the node's topic key. */
export async function didiQuestionOpen(ctx: GuardContext): Promise<GuardCheck> {
  const request = await ctx.store.findOpenGateRequest(
    ctx.node.projectId,
    escalationTopic(ctx.node.id),
  );
  if (request?.owner !== "didi") {
    return result("didi_question_open", false, [], "no open question for Didi");
  }
  return result("didi_question_open", true, [], `question ${request.id} is open`);
}

/** Didi's answer is saved verbatim, on the escalation topic, since the node was escalated to him. */
export async function didiAnswerRecorded(ctx: GuardContext): Promise<GuardCheck> {
  const answer = await latestDidiAnswer(ctx);
  if (!answer)
    return result("didi_answer_recorded", false, [], "no answer from Didi yet");
  if (answer.textVerbatim.trim() === "") {
    return result("didi_answer_recorded", false, [], "the answer has no verbatim text");
  }
  return result(
    "didi_answer_recorded",
    true,
    [],
    `answered by Didi (decision ${answer.id})`,
  );
}

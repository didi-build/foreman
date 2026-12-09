// What the wrapper does after OpenCode ends with success (N-44, D-235): plain code, not the
// model. It reads the run's report from the final message, formats the run's changed files with
// the project's Prettier and pushes that (./format-changes.ts, D-507), opens or reuses the PR for the
// run's branch with the run's GitHub token, and posts the docs note to the state API with the
// run's state API token. Any step that fails turns the run into an error with a text that names
// the step, so the runner records a failed run, never a guessed PR or note. The result line
// then carries the PR, which is the done report's "naming the PR" (contracts/machine-2/code.yaml).
// The runner itself links the PR from GitHub's events and reads the note from the state store.
// When the report is the stopped form (the item needs a product decision or a new feature, D-237),
// the wrapper reads no branch, opens no PR and posts no note: the result is `needs_decision` with
// the reason in `structured`, and the runner asks for the escalation (O-63). Commits the model
// pushed, if any, stay on the branch as they are. A success result also carries the bugs the run
// noticed outside its item, with credential values removed (D-244, O-65): the runner submits each
// as a new idea; the wrapper itself sends them nowhere. A new PR's description is the report's
// summary followed by the branch's commits and changed files, or, when the final message has no
// summary, those facts after a fixed line (./description.ts, O-148, D-426); credential values are
// removed from all of it. It also carries the documentation sites the run asks to add (ADR 0119
// slice 4): each host once, none already on the run's trusted list and none holding a credential
// value, with credential values removed from each reason. The runner opens the requests; the
// wrapper sends them nowhere.
//
// On a Designer run (D-538) the result it reads may come from the run's report turn
// (./report-turn.ts), and the run's work was already committed and pushed before it, whatever the
// end (./save-work.ts); a result it ends as an error gets the sentence that says where that work
// is from ./image.ts, not here.
import { withinFindingBounds } from "../../core/out-of-scope-findings.ts";
import { withinSiteRequestBounds, type SiteRequest } from "../../core/site-requests.ts";
import type { AgentResult } from "../shared/result.ts";
import { redact } from "../shared/result.ts";
import { describeBranch } from "./description.ts";
import type { GitHubApi } from "./github.ts";
import { openOrReusePullRequest } from "./pull-request.ts";
import { MAX_STOP_REASON, parseRunReport, postDocsNote } from "./report.ts";

export interface FinishContext {
  github: GitHubApi;
  repository: string;
  branch: string;
  nodeId: string;
  stateApiUrl: string;
  stateApiToken: string;
  /** Every credential value, removed from the PR's description before it is sent. */
  secrets: readonly string[];
  /** The run's trusted documentation hosts: a site request for one of them is dropped. */
  docsLookupHosts?: readonly string[];
  /**
   * Runs once the report is read and is not the stopped form, before the pull request is opened:
   * past Didi's pick, the option folders Didi did not pick removed (./unpicked-options.ts,
   * D-515), then the run's changed files formatted with the project's Prettier
   * (./format-changes.ts, D-507), then, last, the approved option's folder put back as Didi
   * approved it (./approved-option.ts, D-523). It never fails the run. A Designer run's work was
   * committed and pushed before the run got here (./save-work.ts, D-526, D-538).
   */
  beforePullRequest?: () => Promise<unknown>;
  fetchImpl?: typeof fetch;
}

/** The fixed start of each failure text, so the runner's record says which step failed. */
export const FINISH_FAILURES = {
  report: "the final message has no usable report",
  pullRequest: "the run's pull request was not opened",
  docsNote: "the docs note was not recorded",
} as const;

/**
 * The site requests the runner gets: the first of each host, none for a host already on the run's
 * list, none whose host holds a credential value, and each reason with those values removed.
 */
function requestedSites(
  requests: readonly SiteRequest[],
  listed: readonly string[],
  secrets: readonly string[],
): SiteRequest[] {
  const seen = new Set(listed);
  const kept: SiteRequest[] = [];
  for (const request of requests) {
    if (seen.has(request.host)) continue;
    if (redact(request.host, secrets) !== request.host) continue;
    seen.add(request.host);
    kept.push(
      withinSiteRequestBounds({ ...request, reason: redact(request.reason, secrets) }),
    );
  }
  return kept;
}

const failed = (result: AgentResult, errorText: string): AgentResult => ({
  ...result,
  status: "error",
  errorText,
});

export async function finishRun(
  result: AgentResult,
  context: FinishContext,
): Promise<AgentResult> {
  if (result.status !== "success") return result;
  const parsed = parseRunReport(result.finalText);
  if ("problem" in parsed) {
    return failed(result, `${FINISH_FAILURES.report}: ${parsed.problem}`);
  }
  if ("stopped" in parsed) {
    return {
      ...result,
      status: "needs_decision",
      structured: {
        stopped: parsed.stopped.stopped,
        // Redacting can lengthen the text; the runner refuses a reason over the bound.
        reason: redact(parsed.stopped.reason, context.secrets).slice(
          0,
          MAX_STOP_REASON,
        ),
      },
    };
  }
  const { report } = parsed;
  try {
    await context.beforePullRequest?.();
  } catch {
    // Neither step fails the run: the project's CI and the merge's own guards still check the head.
  }

  const opened = await openOrReusePullRequest({
    github: context.github,
    repository: context.repository,
    branch: context.branch,
    title: redact(report.pullRequestTitle, context.secrets),
    body: async (base) =>
      redact(
        await describeBranch({
          github: context.github,
          repository: context.repository,
          base,
          branch: context.branch,
          summary: report.summary,
        }),
        context.secrets,
      ),
  });
  if (!opened.ok) {
    return failed(result, `${FINISH_FAILURES.pullRequest}: ${opened.text}`);
  }
  const { pullRequest } = opened;

  const posted = await postDocsNote({
    stateApiUrl: context.stateApiUrl,
    token: context.stateApiToken,
    nodeId: context.nodeId,
    pullRequestUrl: pullRequest.url,
    commitSha: pullRequest.headSha,
    docsNote: report.docsNote,
    ...(context.fetchImpl ? { fetchImpl: context.fetchImpl } : {}),
  });
  if (!posted.ok) {
    return failed(
      result,
      `${FINISH_FAILURES.docsNote}: ${
        posted.status === null
          ? "the state API could not be reached"
          : `the state API answered ${posted.status}`
      }`,
    );
  }
  const siteRequests = requestedSites(
    report.siteRequests,
    context.docsLookupHosts ?? [],
    context.secrets,
  );
  return {
    ...result,
    structured: {
      pullRequest: {
        number: pullRequest.number,
        url: pullRequest.url,
        headSha: pullRequest.headSha,
        reused: pullRequest.reused,
      },
      docsNote: { impact: report.docsNote.impact },
      ...(report.outOfScopeFindings.length === 0
        ? {}
        : {
            outOfScopeFindings: redact(report.outOfScopeFindings, context.secrets).map(
              withinFindingBounds,
            ),
          }),
      ...(siteRequests.length === 0 ? {} : { siteRequests }),
    },
  };
}

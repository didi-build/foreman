// QA's verdict shown on the pull request (D-160, D-513). Once a QA review run's end is recorded,
// the runner, never the QA agent, posts the verdict it recorded (`qa_verdict`, written through the
// state API during the run) twice on GitHub, through the QA App:
//
// - a check run named QA on the reviewed commit: `success` or `failure`, a short summary, and each
//   finding as a `failure` annotation on its lines, so it shows in the pull request's checks and on
//   its lines in Files changed. A new commit has no QA check until QA reviews it. Display only:
//   no guard reads it, and it is never a required status check (D-160).
// - a comment in the pull request's conversation, one per verdict and never edited or deleted, so
//   the thread shows each round in order: QA's comment, a new commit, QA's next comment (D-513).
//
// Both say the same thing: the verdict, the commit, the round (this verdict's place among the
// item's review verdicts), each finding with its file and lines, and the out-of-scope findings
// the runner gives the Council as ideas. QA's words are data from a model, so before they reach
// GitHub each is cut to a fixed length, its control characters become spaces, `<` is escaped so it
// cannot open HTML, and `@` is followed by a zero-width space so it cannot mention anyone. The
// visual comparison run (`qa:visual`) posts nothing here.
//
// Posted once: the run-end flow calls this only when it records the run's end, which the store
// does once. A post GitHub refuses is reported in the flow's result and never retried, since
// nothing waits on it; neither post can fail the run or block a move.
import { OUT_OF_SCOPE_FINDINGS } from "./out-of-scope-findings.ts";
import { latest, readCiRun, readQaVerdict } from "./guards/evidence.ts";
import type { Store } from "./store.ts";
import { VISUAL_TASK_TYPE } from "./visual-comparison.ts";

/** The check run's name on the pull request. */
export const QA_CHECK_NAME = "QA";
/** GitHub takes at most 50 annotations in one check run request. */
export const MAX_ANNOTATIONS = 50;
/** One finding's note, or one out-of-scope title, is cut to this many characters. */
export const MAX_NOTE_CHARS = 2000;
/** A check summary or a comment is cut to this many characters, under GitHub's 65,535. */
export const MAX_POST_CHARS = 60_000;
/** The comment's first line, hidden, so a reader of the thread can find QA's comments. */
export const QA_COMMENT_MARKER = "<!-- foreman-qa-verdict -->";

export interface QaAnnotation {
  path: string;
  startLine: number;
  endLine: number;
  message: string;
}

/** The check run, as GitHub's "Create a check run" takes it. */
export interface QaCheck {
  name: string;
  headSha: string;
  conclusion: "success" | "failure";
  title: string;
  summary: string;
  annotations: QaAnnotation[];
}

export type QaPostResult = { posted: true } | { posted: false; reason: string };

/** GitHub's side: the QA App's two posts (src/adapters/github/qa-reports.ts). */
export interface QaReportPoster {
  postCheck(repo: string, check: QaCheck): Promise<QaPostResult>;
  postComment(repo: string, pullRequest: number, body: string): Promise<QaPostResult>;
}

export type QaReportStep =
  | {
      runId: string;
      step: "skipped";
      reason: "not_a_review" | "no_verdict" | "no_pull_request" | "no_project";
    }
  | {
      runId: string;
      step: "posted";
      pullRequest: number;
      check: QaPostResult;
      comment: QaPostResult;
    };

/** A verdict as the posts show it. */
export interface QaReportVerdict {
  verdict: "pass" | "fail";
  headSha: string;
  round: number;
  findings: { path: string; startLine: number; endLine: number; note: string }[];
  outOfScope: string[];
}

/** QA's words made safe to show on GitHub: one length, no control characters, no HTML, no mention. */
export function safeText(text: string, max = MAX_NOTE_CHARS): string {
  // Control characters become spaces, except a line break or a tab.
  const flat = Array.from(text, (c) => {
    const code = c.charCodeAt(0);
    const control = code < 0x20 || (code >= 0x7f && code <= 0x9f);
    return control && c !== "\n" && c !== "\t" ? " " : c;
  })
    .join("")
    .trim();
  const cut = flat.length > max ? `${flat.slice(0, max - 3).trimEnd()}...` : flat;
  return cut.replace(/</g, "&lt;").replace(/@/g, "@\u200b");
}

const lines = (f: { startLine: number; endLine: number }) =>
  f.startLine === f.endLine
    ? `line ${f.startLine}`
    : `lines ${f.startLine} to ${f.endLine}`;

const short = (sha: string) => sha.slice(0, 7);

function headline(v: QaReportVerdict): string {
  const what = v.verdict === "pass" ? "pass" : "fail";
  return `QA: ${what} on ${short(v.headSha)} (round ${v.round})`;
}

/** The findings and out-of-scope lines both posts share. */
function body(v: QaReportVerdict): string[] {
  const out: string[] = [];
  if (v.findings.length === 0) {
    out.push(
      v.verdict === "pass"
        ? "QA found no blocking problem."
        : "QA failed the commit and listed no finding.",
    );
  } else {
    const count =
      v.findings.length === 1
        ? "1 blocking problem"
        : `${v.findings.length} blocking problems`;
    out.push(`QA found ${count}:`, "");
    v.findings.forEach((f, i) => {
      // One line per finding, so the list stays a list; the check's annotation keeps the note whole.
      const note = safeText(f.note).replace(/\s*\n\s*/g, " ");
      out.push(`${i + 1}. \`${safeText(f.path, 300)}\`, ${lines(f)}: ${note}`);
    });
  }
  if (v.outOfScope.length > 0) {
    out.push("", "Seen outside this item, sent to the Council as new ideas:");
    for (const title of v.outOfScope) out.push(`- ${safeText(title, 300)}`);
  }
  return out;
}

/** A whole post, cut to GitHub's bound with a line saying so. */
const bounded = (text: string): string =>
  text.length > MAX_POST_CHARS
    ? `${text.slice(0, MAX_POST_CHARS)}\n\n(Cut here: the full verdict is in Foreman's records.)`
    : text;

/** The check run for a verdict (D-160). */
export function qaCheckOf(v: QaReportVerdict): QaCheck {
  return {
    name: QA_CHECK_NAME,
    headSha: v.headSha,
    conclusion: v.verdict === "pass" ? "success" : "failure",
    title: headline(v),
    summary: bounded(body(v).join("\n")),
    annotations: v.findings.slice(0, MAX_ANNOTATIONS).map((f) => ({
      path: f.path,
      startLine: f.startLine,
      endLine: f.endLine,
      message: safeText(f.note),
    })),
  };
}

/** The pull request comment for a verdict (D-513). */
export function qaCommentOf(v: QaReportVerdict): string {
  return bounded(
    [
      QA_COMMENT_MARKER,
      `**${headline(v)}**`,
      "",
      ...body(v),
      "",
      `_Posted by Foreman for its QA bot. A new commit gets a new QA comment; the QA check on ${short(v.headSha)} shows this verdict too._`,
    ].join("\n"),
  );
}

export interface QaReportDeps {
  store: Store;
  qaReports: QaReportPoster;
}

export function createQaReports(deps: QaReportDeps) {
  const { store, qaReports } = deps;
  return {
    /** Posts the verdict a QA review run recorded, as a check run and a comment, or says why not. */
    async publish(runId: string): Promise<QaReportStep> {
      const run = await store.getRun(runId);
      if (!run?.nodeId || run.bot !== "qa" || run.taskType === VISUAL_TASK_TYPE) {
        return { runId, step: "skipped", reason: "not_a_review" };
      }
      const verdicts = await store.listEvidence({
        nodeId: run.nodeId,
        kind: "qa_verdict",
      });
      const index = verdicts.findIndex((e) => e.runId === runId);
      const evidence = index === -1 ? undefined : verdicts[index];
      const verdict = evidence ? readQaVerdict(evidence.payload) : null;
      if (!evidence || !verdict || evidence.commitSha === null) {
        return { runId, step: "skipped", reason: "no_verdict" };
      }
      const headSha = evidence.commitSha;
      const ci = latest(
        await store.listEvidence({
          nodeId: run.nodeId,
          kind: "ci_run",
          commitSha: headSha,
        }),
      );
      const pullRequest = ci ? readCiRun(ci.payload)?.pr : undefined;
      if (pullRequest === undefined) {
        return { runId, step: "skipped", reason: "no_pull_request" };
      }
      const project = await store.getProject(run.projectId);
      if (!project) return { runId, step: "skipped", reason: "no_project" };
      const payload = evidence.payload as Record<string, unknown>;
      const outside = Array.isArray(payload[OUT_OF_SCOPE_FINDINGS])
        ? (payload[OUT_OF_SCOPE_FINDINGS] as unknown[])
            .map((f) =>
              typeof f === "object" &&
              f !== null &&
              typeof (f as { title?: unknown }).title === "string"
                ? (f as { title: string }).title
                : null,
            )
            .filter((t): t is string => t !== null)
        : [];
      const shown: QaReportVerdict = {
        verdict: verdict.verdict,
        headSha,
        // The verdict's place among the item's review verdicts, oldest first.
        round: index + 1,
        findings: verdict.findings,
        outOfScope: outside,
      };
      const check = await qaReports.postCheck(project.repo, qaCheckOf(shown));
      const comment = await qaReports.postComment(
        project.repo,
        pullRequest,
        qaCommentOf(shown),
      );
      return { runId, step: "posted", pullRequest, check, comment };
    },
  };
}

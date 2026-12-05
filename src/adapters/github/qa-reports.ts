// The QA App's two posts that show QA's verdict on a pull request (D-160, D-513,
// ../../core/qa-report.ts): GitHub's "Create a check run" (`POST /repos/{owner}/{repo}/check-runs`,
// Checks write) and "Create an issue comment" (`POST /repos/{owner}/{repo}/issues/{n}/comments`,
// Pull requests write on a pull request, D-522), each with its own token from ./qa-report-tokens.ts for the one repository. A
// repository that is not `didi-build/<name>`, a mint refused, a status other than 201 and a network
// failure are each a fixed reason in the result, never an error: nothing waits on these posts. The
// answer's body is not read past its status, the token is never kept or logged, and no text from
// GitHub reaches the result.
import {
  GITHUB_ORGANIZATION,
  organizationRepositoryName,
} from "../../core/bootstrap-access.ts";
import type { QaCheck, QaPostResult, QaReportPoster } from "../../core/qa-report.ts";
import type { GitHubPostHttp } from "./post-http.ts";
import type { QaReportPost, QaReportTokens } from "./qa-report-tokens.ts";

/** The most bytes of GitHub's answer the runner reads; it only needs the status. */
const MAX_ANSWER_BYTES = 256 * 1024;

export interface GitHubQaReportOptions {
  tokens: QaReportTokens;
  post: GitHubPostHttp;
}

export function createGitHubQaReports(options: GitHubQaReportOptions): QaReportPoster {
  async function send(
    repo: string,
    what: QaReportPost,
    path: (name: string) => string,
    body: Record<string, unknown>,
  ): Promise<QaPostResult> {
    const name = organizationRepositoryName(repo);
    if (name === null) {
      return { posted: false, reason: `not a repository of ${GITHUB_ORGANIZATION}` };
    }
    let token: string;
    try {
      token = await options.tokens.mint(repo, what);
    } catch {
      return { posted: false, reason: `the QA App's ${what} token was refused` };
    }
    try {
      const answer = await options.post.post({
        path: path(name),
        token,
        body,
        maxBytes: MAX_ANSWER_BYTES,
      });
      return answer.status === 201
        ? { posted: true }
        : {
            posted: false,
            reason: `GitHub answered the ${what} with ${answer.status}`,
          };
    } catch {
      return { posted: false, reason: `GitHub could not be reached for the ${what}` };
    }
  }

  return {
    postCheck(repo, check: QaCheck) {
      return send(
        repo,
        "check",
        (name) => `/repos/${GITHUB_ORGANIZATION}/${name}/check-runs`,
        {
          name: check.name,
          head_sha: check.headSha,
          status: "completed",
          conclusion: check.conclusion,
          output: {
            title: check.title,
            summary: check.summary,
            annotations: check.annotations.map((a) => ({
              path: a.path,
              start_line: a.startLine,
              end_line: a.endLine,
              annotation_level: "failure",
              message: a.message,
            })),
          },
        },
      );
    },
    postComment(repo, pullRequest, body) {
      if (!Number.isSafeInteger(pullRequest) || pullRequest <= 0) {
        return Promise.resolve({ posted: false, reason: "not a pull request number" });
      }
      return send(
        repo,
        "comment",
        (name) =>
          `/repos/${GITHUB_ORGANIZATION}/${name}/issues/${pullRequest}/comments`,
        { body },
      );
    },
  };
}

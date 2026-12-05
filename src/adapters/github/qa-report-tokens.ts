// The QA App's report tokens (D-160, D-513). After QA's verdict is recorded, the runner, never
// the QA agent, shows it on the pull request: a check run named QA on the head commit, and one
// comment per verdict in the pull request's conversation (./qa-reports.ts). Each post mints its
// own token from the QA App for one repository of `didi-build` and one permission:
//
//   the check:   {"repositories":["<name>"],"permissions":{"checks":"write"}}
//   the comment: {"repositories":["<name>"],"permissions":{"pull_requests":"write"}}
//
// A pull request's conversation comment is GitHub's issue comment ("Create an issue comment",
// `POST /repos/{owner}/{repo}/issues/{issue_number}/comments`). GitHub refuses it with 403 on a
// pull request to a token with Issues write alone, so the comment's token asks for Pull requests
// write (D-522). That permission could also review or close a pull request, never merge one
// (merging needs Contents write, which the QA App does not have), and this token is used for the
// one comment only, by the runner, never by the QA agent. Didi gave the QA App Checks read and
// write on 2026-12-02 and Pull requests read and write on 2026-12-05 (runbook step 13).
//
// The QA App's installation is found as a run's token finds it (./installation-tokens.ts), and
// the mint is the shared narrow mint (./narrow-tokens.ts): a refused mint, and a token granted
// wider than asked, are refused there and never tried again. A repository that is not exactly
// `didi-build/<name>` is refused before anything is signed or sent. The QA run's own token is
// unchanged and read-only. Nothing here logs, and no token is kept.
import {
  GITHUB_ORGANIZATION,
  organizationRepositoryName,
} from "../../core/bootstrap-access.ts";
import { installationIdOf } from "./installation-tokens.ts";
import { mintNarrowToken, type GitHubAppJwt } from "./narrow-tokens.ts";
import type { GitHubPostHttp } from "./post-http.ts";
import type { GitHubHttp } from "./runner-app-tokens.ts";

/** What each post's token asks for, exactly. */
export const QA_REPORT_TOKEN_PERMISSIONS = {
  check: { checks: "write" },
  comment: { pull_requests: "write" },
} as const;

export type QaReportPost = keyof typeof QA_REPORT_TOKEN_PERMISSIONS;

export interface QaReportTokens {
  /** A new token for `repository` only, with the one permission `post` needs. Never logged. */
  mint(repository: string, post: QaReportPost): Promise<string>;
}

/** A request refused, or a lookup or mint GitHub refused. Names the App, never a token. */
export class QaReportTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QaReportTokenError";
  }
}

export interface QaReportTokenOptions {
  /** The QA App, signing with its own key and id. */
  appJwt: GitHubAppJwt;
  /** The installation lookup, with the App's JWT. */
  http: GitHubHttp;
  /** The mint, with the App's JWT. */
  post: GitHubPostHttp;
}

export function createQaReportTokens(options: QaReportTokenOptions): QaReportTokens {
  const fail = (message: string) => new QaReportTokenError(message);
  return {
    async mint(repository, post) {
      const permissions = QA_REPORT_TOKEN_PERMISSIONS[post];
      if (!Object.hasOwn(QA_REPORT_TOKEN_PERMISSIONS, post)) {
        throw fail("The QA App's report token is only for the check or the comment");
      }
      const name = organizationRepositoryName(repository);
      if (name === null) {
        throw fail(
          `The QA App's report token is only for a repository of ${GITHUB_ORGANIZATION}`,
        );
      }
      const installationId = await installationIdOf(
        options.http,
        options.appJwt,
        name,
        "QA App",
      );
      return mintNarrowToken(
        { appJwt: options.appJwt, installationId, http: options.post },
        { repositories: [name], permissions },
        `the QA App's ${post} token`,
        fail,
      );
    },
  };
}

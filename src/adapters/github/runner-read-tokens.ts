// The runner App's read-only installation tokens (D-267, D-365, O-125, D-381): the real
// `RunnerAppTokens` port of ./runner-app-tokens.ts. Each token is minted through the shared narrow
// mint (./narrow-tokens.ts), signed with the runner App's own key, for exactly one repository of
// `didi-build` and exactly one permission at the read level:
//
//   {"repositories":["<name>"],"permissions":{"contents":"read"}}
//   {"repositories":["<name>"],"permissions":{"actions":"read"}}
//   {"repositories":["<name>"],"permissions":{"pull_requests":"read"}}
//   {"repositories":["<name>"],"permissions":{"checks":"read"}}
//   {"repositories":["<name>"],"permissions":{"vulnerability_alerts":"read"}}
//   {"repositories":["<name>"],"permissions":{"security_events":"read"}}
//
// Pull requests and check runs are the runner's own GitHub client's reads (./runner-github.ts,
// D-381), both in D-365's runner App permissions. The last two are for the projects' health
// (./repository-health.ts, D-663). A repository that is not
// exactly `didi-build/<name>` with a name GitHub allows (`organizationRepositoryName`, narrower
// than `REPOSITORY`), and a permission that is not one of these, are refused before anything is
// signed or sent. No level but read is ever asked for here: the merge's `contents: write` has its
// own port (./merge-tokens.ts). A refused mint, and a
// token GitHub grants wider than asked, are refused by the shared mint and never tried again.
//
// Kept apart from ./runner-app-tokens.ts, which the repo map and QA fetch images copy as it is, so
// those images gain no file. Nothing here logs, and the token is never kept.
import {
  GITHUB_ORGANIZATION,
  organizationRepositoryName,
} from "../../core/bootstrap-access.ts";
import { mintNarrowToken, type NarrowTokenOptions } from "./narrow-tokens.ts";
import type {
  RunnerAppTokenRequest,
  RunnerAppTokens,
  RunnerReadPermission,
} from "./runner-app-tokens.ts";

/** The read permissions of D-267, D-365 (D-381) and D-663, each minted on its own. */
export const RUNNER_READ_PERMISSIONS: readonly RunnerReadPermission[] = [
  "contents",
  "actions",
  "pull_requests",
  "checks",
  "vulnerability_alerts",
  "security_events",
];

/** A request the runner App's read tokens refuse, or a refused mint. Never names a token. */
export class RunnerAppTokenError extends Error {
  /** GitHub's status when GitHub refused the mint; absent when nothing was sent or the answer was bad. */
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "RunnerAppTokenError";
    this.status = status;
  }
}

export function createRunnerAppTokens(options: NarrowTokenOptions): RunnerAppTokens {
  const fail = (message: string, status?: number) =>
    new RunnerAppTokenError(message, status);
  return {
    async mint({ repository, permission }: RunnerAppTokenRequest) {
      const name = organizationRepositoryName(repository);
      if (name === null) {
        throw fail(
          `The runner App's read token is only for a repository of ${GITHUB_ORGANIZATION}`,
        );
      }
      if (!RUNNER_READ_PERMISSIONS.includes(permission)) {
        throw fail(
          `The runner App's read token is only for ${RUNNER_READ_PERMISSIONS.join(", ")}`,
        );
      }
      return mintNarrowToken(
        options,
        { repositories: [name], permissions: { [permission]: "read" } },
        `the runner App's ${permission} read token`,
        fail,
      );
    },
  };
}

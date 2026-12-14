// The runner App's screen lock image token (ADR 0121 slice 1, D-557, D-365). Only the screen
// lock's image write (./screen-lock-images.ts) mints it, for one post. The installation token
// request names exactly one repository of `didi-build` and one permission:
//
//   {"repositories":["<name>"],"permissions":{"contents":"write"}}
//
// It is a second use of the Contents write D-365 gave the runner App for its merge: the image
// write commits the checked PNGs of one comment to `refs/foreman/screen-lock/<pull request>`
// with GitHub's Git data API, which needs Contents write. No new permission.
//
// A port of its own, apart from the merge token (./merge-tokens.ts) and the read tokens
// (./runner-read-tokens.ts), so no other code can mint it. A repository that is not exactly
// `didi-build/<name>` is refused before anything is signed or sent. A refused mint, and a token
// GitHub grants wider than asked, are refused by the shared mint (./narrow-tokens.ts) and never
// tried again. Nothing here logs, and the token is never kept.
import {
  GITHUB_ORGANIZATION,
  organizationRepositoryName,
} from "../../core/bootstrap-access.ts";
import { mintNarrowToken, type NarrowTokenOptions } from "./narrow-tokens.ts";

/** The image token's permissions, exactly. */
export const SCREEN_LOCK_IMAGE_TOKEN_PERMISSIONS = { contents: "write" } as const;

export interface ScreenLockImageTokens {
  /** A new installation token for `repository` only, with `contents: write`. Never logged. */
  mint(repository: string): Promise<string>;
}

/** A request the image token refuses, or a refused mint. Never names a token. */
export class ScreenLockImageTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScreenLockImageTokenError";
  }
}

export function createScreenLockImageTokens(
  options: NarrowTokenOptions,
): ScreenLockImageTokens {
  const fail = (message: string) => new ScreenLockImageTokenError(message);
  return {
    async mint(repository) {
      const name = organizationRepositoryName(repository);
      if (name === null) {
        throw fail(
          `The runner App's screen lock image token is only for a repository of ${GITHUB_ORGANIZATION}`,
        );
      }
      return mintNarrowToken(
        options,
        { repositories: [name], permissions: SCREEN_LOCK_IMAGE_TOKEN_PERMISSIONS },
        "the runner App's screen lock image token",
        fail,
      );
    },
  };
}

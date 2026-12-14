// The screen lock's images on GitHub (ADR 0121 slice 1, D-557, ../../core/screen-lock-report.ts).
// One post's checked PNGs become one commit on the pull request's own reference,
// `refs/foreman/screen-lock/<pull request number>`, in the project's repository. It is not a
// branch: it does not show in the branch list and starts no CI. Each post's commit has only that
// post's files, and its parent is the reference's previous tip, so every earlier comment's images
// stay reachable. The comment links each file by its raw address at the commit.
//
// GitHub's Git data API, each call with the one token from ./screen-lock-image-tokens.ts
// (`contents: write` on the one repository, minted for this post):
//
//   1. "Get a reference"        GET   /repos/{o}/{r}/git/ref/foreman/screen-lock/<n>  (200, or 404)
//   2. "Create a blob"          POST  /repos/{o}/{r}/git/blobs    each file, base64   (201)
//   3. "Create a tree"          POST  /repos/{o}/{r}/git/trees    no base tree        (201)
//   4. "Create a commit"        POST  /repos/{o}/{r}/git/commits  parent: the tip     (201)
//   5. "Create a reference"     POST  /repos/{o}/{r}/git/refs     on the first post   (201)
//      or "Update a reference"  PATCH /repos/{o}/{r}/git/refs/foreman/screen-lock/<n>,
//                               `force: false`, so it only moves forward             (200)
//
// A repository that is not `didi-build/<name>`, a pull request number that is not positive, a file
// name not made by the lock's report, a refused mint, any other status, an answer with no commit
// hash, and a network failure are each a fixed reason in the result, never an error: nothing
// waits on the images. Nothing is tried again. The answers are read only for their hashes, the
// token is never kept or logged, and no text from GitHub reaches the result.
import {
  GITHUB_ORGANIZATION,
  organizationRepositoryName,
} from "../../core/bootstrap-access.ts";
import type {
  LockImageFile,
  LockImagesResult,
  ScreenLockImages,
} from "../../core/screen-lock-report.ts";
import type { GitHubPostHttp } from "./post-http.ts";
import type { GitHubHttp } from "./runner-app-tokens.ts";
import type { ScreenLockImageTokens } from "./screen-lock-image-tokens.ts";
import type { GitHubWriteHttp } from "./write-http.ts";

/** The most bytes of GitHub's answer the runner reads; it only needs a hash. */
const MAX_ANSWER_BYTES = 256 * 1024;

/** A file name the lock's report makes: lowercase letters, digits and hyphens, then `.png`. */
const FILE = /^[a-z0-9][a-z0-9-]{0,199}\.png$/;
const COMMIT = /^[0-9a-f]{40}$/;

/** The pull request's image reference, without `refs/`. */
export const screenLockImageRef = (pullRequest: number): string =>
  `foreman/screen-lock/${pullRequest}`;

export interface GitHubScreenLockImageOptions {
  tokens: ScreenLockImageTokens;
  /** The reference's read. */
  http: GitHubHttp;
  /** The blobs, the tree, the commit and the new reference. */
  post: GitHubPostHttp;
  /** The reference's move. */
  write: GitHubWriteHttp;
}

/** A step that did not go as asked; its message is the result's fixed reason. */
class Refused extends Error {}

/** The hash in GitHub's JSON answer (`sha`, or `object.sha` for a reference), or null. */
function hashIn(body: Uint8Array, ofReference: boolean): string | null {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(body).toString("utf8"));
  } catch {
    return null;
  }
  const holder =
    ofReference && typeof value === "object" && value !== null
      ? (value as { object?: unknown }).object
      : value;
  const sha =
    typeof holder === "object" && holder !== null
      ? (holder as { sha?: unknown }).sha
      : undefined;
  return typeof sha === "string" && COMMIT.test(sha) ? sha : null;
}

export function createGitHubScreenLockImages(
  options: GitHubScreenLockImageOptions,
): ScreenLockImages {
  return {
    async write(repo, pullRequest, files, message): Promise<LockImagesResult> {
      const name = organizationRepositoryName(repo);
      if (name === null) {
        return { written: false, reason: `not a repository of ${GITHUB_ORGANIZATION}` };
      }
      if (!Number.isSafeInteger(pullRequest) || pullRequest <= 0) {
        return { written: false, reason: "not a pull request number" };
      }
      const paths = files.map((f: LockImageFile) => f.path);
      if (
        paths.length === 0 ||
        !paths.every((p) => FILE.test(p)) ||
        new Set(paths).size !== paths.length
      ) {
        return { written: false, reason: "not a list of the lock's image files" };
      }
      let token: string;
      try {
        token = await options.tokens.mint(repo);
      } catch {
        return {
          written: false,
          reason: "the runner App's screen lock image token was refused",
        };
      }
      const git = `/repos/${GITHUB_ORGANIZATION}/${name}/git`;
      const ref = screenLockImageRef(pullRequest);
      /** One POST that must answer 201; its answer's body. */
      const send = async (
        what: string,
        path: string,
        body: Record<string, unknown>,
      ) => {
        const answer = await options.post.post({
          path: `${git}/${path}`,
          token,
          body,
          maxBytes: MAX_ANSWER_BYTES,
        });
        if (answer.status !== 201) {
          throw new Refused(`GitHub answered the ${what} with ${answer.status}`);
        }
        return answer.body;
      };
      /** One POST that must answer 201 with the new object's hash. */
      const create = async (
        what: string,
        path: string,
        body: Record<string, unknown>,
      ) => {
        const sha = hashIn(await send(what, path, body), false);
        if (sha === null)
          throw new Refused(`GitHub's answer to the ${what} has no hash`);
        return sha;
      };
      try {
        const tip = await options.http.get({
          path: `${git}/ref/${ref}`,
          token,
          accept: "json",
          maxBytes: MAX_ANSWER_BYTES,
        });
        let parent: string | null = null;
        if (tip.status === 200) {
          parent = hashIn(tip.body, true);
          if (parent === null) {
            throw new Refused("GitHub's answer to the reference read has no hash");
          }
        } else if (tip.status !== 404) {
          throw new Refused(`GitHub answered the reference read with ${tip.status}`);
        }
        const blobs: string[] = [];
        for (const file of files) {
          blobs.push(
            await create("image file", "blobs", {
              content: Buffer.from(file.bytes).toString("base64"),
              encoding: "base64",
            }),
          );
        }
        const tree = await create("tree", "trees", {
          tree: files.map((file, i) => ({
            path: file.path,
            mode: "100644",
            type: "blob",
            sha: blobs[i],
          })),
        });
        const commit = await create("commit", "commits", {
          message,
          tree,
          parents: parent === null ? [] : [parent],
        });
        if (parent === null) {
          await send("new reference", "refs", { ref: `refs/${ref}`, sha: commit });
        } else {
          const moved = await options.write.send({
            method: "PATCH",
            path: `${git}/refs/${ref}`,
            token,
            body: { sha: commit, force: false },
            maxBytes: MAX_ANSWER_BYTES,
          });
          if (moved.status !== 200) {
            throw new Refused(
              `GitHub answered the reference move with ${moved.status}`,
            );
          }
        }
        return { written: true, commitSha: commit };
      } catch (error) {
        return error instanceof Refused
          ? { written: false, reason: error.message }
          : { written: false, reason: "GitHub could not be reached for the images" };
      }
    },
  };
}

// Seam: the screen lock's image write (unit with fakes, ADR 0121 slice 1, D-557). A fake GitHub
// keeps references, blobs, trees and commits in memory and answers the Git data API in its REST
// shape; a fake token port stands in for the runner App's image token. Covered: the blobs, a tree
// with only the post's files, a commit on the reference's tip, the reference created on the first
// post and moved forward (not forced) on the next; a refused mint; each status other than the one
// asked; an answer with no hash; a network failure; and requests refused before any mint. Every
// refusal is a fixed reason that never carries the token or GitHub's words. No network, no real
// token.
import { describe, expect, it } from "vitest";

import type { LockImageFile } from "../../core/screen-lock-report.ts";
import type { GitHubPostHttp } from "./post-http.ts";
import type { GitHubHttp } from "./runner-app-tokens.ts";
import type { ScreenLockImageTokens } from "./screen-lock-image-tokens.ts";
import { createGitHubScreenLockImages } from "./screen-lock-images.ts";
import type { GitHubWriteHttp } from "./write-http.ts";

const REPO = "didi-build/form-trial";
const GIT = "/repos/didi-build/form-trial/git";
const TOKEN = "fake-screen-lock-image-token-not-real";
const SECRET_WORDS = "GitHub's own words, never shown";

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

const FILES: LockImageFile[] = [
  {
    path: "abcdef1-1-checkout-home-phone-approved.png",
    bytes: new Uint8Array([1, 2, 3]),
  },
  {
    path: "abcdef1-1-checkout-home-phone-head.png",
    bytes: new Uint8Array([4, 5, 6, 7]),
  },
];

interface Call {
  method: string;
  path: string;
  token: string;
  body?: unknown;
}

/** Which step answers otherwise: a status, an answer with no hash, or a throw. */
type Fault = { at: string; status?: number; noHash?: boolean; throws?: boolean };

/** A fake GitHub holding references and objects, answering as the Git data API does. */
function fakeGitHub() {
  const refs = new Map<string, string>();
  const calls: Call[] = [];
  const mints: string[] = [];
  let count = 0;
  let fault: Fault | null = null;
  let mintRefused = false;
  const nextSha = () => (++count).toString(16).padStart(40, "0");
  /** The step a request is: `ref read`, `blob`, `tree`, `commit`, `new ref` or `ref move`. */
  const faulted = (step: string) => {
    if (fault?.at !== step) return null;
    if (fault.throws) throw new Error("socket hang up");
    return fault;
  };
  const answer = (step: string, status: number, value: Record<string, unknown>) => {
    const f = faulted(step);
    if (f?.status !== undefined) {
      return { status: f.status, body: json({ message: SECRET_WORDS, token: TOKEN }) };
    }
    return {
      status,
      body: json(f?.noHash ? { ...value, sha: undefined, object: {} } : value),
    };
  };
  const tokens: ScreenLockImageTokens = {
    async mint(repository) {
      mints.push(repository);
      if (mintRefused) throw new Error(`refused ${TOKEN}`);
      return TOKEN;
    },
  };
  const http: GitHubHttp = {
    async get(request) {
      calls.push({ method: "GET", path: request.path, token: request.token });
      const ref = request.path.slice(`${GIT}/ref/`.length);
      const sha = refs.get(ref);
      if (sha === undefined && fault?.at !== "ref read") {
        return { status: 404, body: json({ message: "Not Found" }) };
      }
      return answer("ref read", 200, {
        ref: `refs/${ref}`,
        object: { sha, type: "commit" },
      });
    },
  };
  const post: GitHubPostHttp = {
    async post(request) {
      calls.push({
        method: "POST",
        path: request.path,
        token: request.token,
        body: structuredClone(request.body),
      });
      const what = request.path.slice(GIT.length + 1);
      if (what === "blobs") return answer("blob", 201, { sha: nextSha() });
      if (what === "trees") return answer("tree", 201, { sha: nextSha(), tree: [] });
      if (what === "commits") return answer("commit", 201, { sha: nextSha() });
      const body = request.body as { ref: string; sha: string };
      const name = body.ref.slice("refs/".length);
      if (refs.has(name)) return { status: 422, body: json({ message: "exists" }) };
      const made = answer("new ref", 201, { ref: body.ref, object: { sha: body.sha } });
      if (made.status === 201) refs.set(name, body.sha);
      return made;
    },
  };
  const write: GitHubWriteHttp = {
    async send(request) {
      calls.push({
        method: request.method,
        path: request.path,
        token: request.token,
        body: structuredClone(request.body),
      });
      const name = request.path.slice(`${GIT}/refs/`.length);
      const moved = answer("ref move", 200, { ref: `refs/${name}`, object: {} });
      if (moved.status === 200) refs.set(name, (request.body as { sha: string }).sha);
      return moved;
    },
  };
  return {
    images: createGitHubScreenLockImages({ tokens, http, post, write }),
    refs,
    calls,
    mints,
    fail: (f: Fault) => {
      fault = f;
    },
    refuseMint: () => {
      mintRefused = true;
    },
  };
}

describe("the screen lock's image write (unit with fakes, ADR 0121 slice 1)", () => {
  it("creates the reference on the first post, then moves it forward on the next, each commit holding only its post's files", async () => {
    const g = fakeGitHub();
    const first = await g.images.write(
      REPO,
      7,
      FILES,
      "Foreman screen lock images for abcdef1",
    );
    expect(first).toEqual({ written: true, commitSha: "4".padStart(40, "0") });
    expect(g.calls).toEqual([
      { method: "GET", path: `${GIT}/ref/foreman/screen-lock/7`, token: TOKEN },
      {
        method: "POST",
        path: `${GIT}/blobs`,
        token: TOKEN,
        body: { content: "AQID", encoding: "base64" },
      },
      {
        method: "POST",
        path: `${GIT}/blobs`,
        token: TOKEN,
        body: { content: "BAUGBw==", encoding: "base64" },
      },
      {
        method: "POST",
        path: `${GIT}/trees`,
        token: TOKEN,
        // No base tree: the commit holds only this post's files.
        body: {
          tree: [
            {
              path: FILES[0]!.path,
              mode: "100644",
              type: "blob",
              sha: "1".padStart(40, "0"),
            },
            {
              path: FILES[1]!.path,
              mode: "100644",
              type: "blob",
              sha: "2".padStart(40, "0"),
            },
          ],
        },
      },
      {
        method: "POST",
        path: `${GIT}/commits`,
        token: TOKEN,
        body: {
          message: "Foreman screen lock images for abcdef1",
          tree: "3".padStart(40, "0"),
          parents: [],
        },
      },
      {
        method: "POST",
        path: `${GIT}/refs`,
        token: TOKEN,
        body: {
          ref: "refs/foreman/screen-lock/7",
          sha: first.written ? first.commitSha : "",
        },
      },
    ]);
    expect(g.mints).toEqual([REPO]);

    g.calls.length = 0;
    const next = await g.images.write(
      REPO,
      7,
      [FILES[1]!],
      "Foreman screen lock images for 1234567",
    );
    expect(next).toEqual({ written: true, commitSha: "7".padStart(40, "0") });
    expect(g.calls.map((c) => [c.method, c.path])).toEqual([
      ["GET", `${GIT}/ref/foreman/screen-lock/7`],
      ["POST", `${GIT}/blobs`],
      ["POST", `${GIT}/trees`],
      ["POST", `${GIT}/commits`],
      ["PATCH", `${GIT}/refs/foreman/screen-lock/7`],
    ]);
    expect(g.calls[2]?.body).toEqual({
      tree: [
        {
          path: FILES[1]!.path,
          mode: "100644",
          type: "blob",
          sha: "5".padStart(40, "0"),
        },
      ],
    });
    // The parent is the previous post's commit, and the move is never forced.
    expect(g.calls[3]?.body).toMatchObject({ parents: ["4".padStart(40, "0")] });
    expect(g.calls[4]?.body).toEqual({ sha: "7".padStart(40, "0"), force: false });
    expect(g.refs.get("foreman/screen-lock/7")).toBe("7".padStart(40, "0"));
    // Another pull request has its own reference.
    expect(await g.images.write(REPO, 8, FILES, "m")).toMatchObject({ written: true });
    expect([...g.refs.keys()]).toEqual([
      "foreman/screen-lock/7",
      "foreman/screen-lock/8",
    ]);
    expect(g.mints).toEqual([REPO, REPO, REPO]);
  });

  it("refuses a repository outside didi-build, a pull request number that is not positive and a file name it did not make, before any mint", async () => {
    const cases: [string, number, LockImageFile[], string][] = [
      ["octo-org/form-trial", 7, FILES, "not a repository of didi-build"],
      ["didi-build/a/b", 7, FILES, "not a repository of didi-build"],
      [REPO, 0, FILES, "not a pull request number"],
      [REPO, 1.5, FILES, "not a pull request number"],
      [REPO, 7, [], "not a list of the lock's image files"],
      [
        REPO,
        7,
        [{ path: "../x.png", bytes: new Uint8Array() }],
        "not a list of the lock's image files",
      ],
      [
        REPO,
        7,
        [{ path: "A.png", bytes: new Uint8Array() }],
        "not a list of the lock's image files",
      ],
      [
        REPO,
        7,
        [{ path: "a.svg", bytes: new Uint8Array() }],
        "not a list of the lock's image files",
      ],
      [REPO, 7, [FILES[0]!, FILES[0]!], "not a list of the lock's image files"],
    ];
    for (const [repo, pullRequest, files, reason] of cases) {
      const g = fakeGitHub();
      expect(await g.images.write(repo, pullRequest, files, "m")).toEqual({
        written: false,
        reason,
      });
      expect([g.mints, g.calls]).toEqual([[], []]);
    }
  });

  it("reports a refused mint as a fixed reason and sends nothing", async () => {
    const g = fakeGitHub();
    g.refuseMint();
    expect(await g.images.write(REPO, 7, FILES, "m")).toEqual({
      written: false,
      reason: "the runner App's screen lock image token was refused",
    });
    expect(g.calls).toEqual([]);
  });

  it("stops at the first status other than the one asked, with a fixed reason naming the step and the status", async () => {
    const cases: [Fault, string, number][] = [
      [
        { at: "ref read", status: 403 },
        "GitHub answered the reference read with 403",
        1,
      ],
      [{ at: "blob", status: 422 }, "GitHub answered the image file with 422", 2],
      [{ at: "tree", status: 500 }, "GitHub answered the tree with 500", 4],
      [{ at: "commit", status: 409 }, "GitHub answered the commit with 409", 5],
      [{ at: "new ref", status: 422 }, "GitHub answered the new reference with 422", 6],
    ];
    for (const [fault, reason, calls] of cases) {
      const g = fakeGitHub();
      g.fail(fault);
      const result = await g.images.write(REPO, 7, FILES, "m");
      expect(result).toEqual({ written: false, reason });
      expect(g.calls).toHaveLength(calls);
      expect(JSON.stringify(result)).not.toContain(TOKEN);
      expect(JSON.stringify(result)).not.toContain(SECRET_WORDS);
    }
    // A move refused (the tip moved meanwhile: GitHub refuses a move that is not forward).
    const g = fakeGitHub();
    expect(await g.images.write(REPO, 7, FILES, "m")).toMatchObject({ written: true });
    g.fail({ at: "ref move", status: 422 });
    expect(await g.images.write(REPO, 7, FILES, "m")).toEqual({
      written: false,
      reason: "GitHub answered the reference move with 422",
    });
  });

  it("refuses an answer with no hash, and reports a network failure at any step as a fixed reason", async () => {
    for (const at of ["blob", "tree", "commit"]) {
      const g = fakeGitHub();
      g.fail({ at, noHash: true });
      const what = at === "blob" ? "image file" : at;
      expect(await g.images.write(REPO, 7, FILES, "m")).toEqual({
        written: false,
        reason: `GitHub's answer to the ${what} has no hash`,
      });
    }
    const read = fakeGitHub();
    read.fail({ at: "ref read", noHash: true });
    expect(await read.images.write(REPO, 7, FILES, "m")).toEqual({
      written: false,
      reason: "GitHub's answer to the reference read has no hash",
    });
    for (const at of ["ref read", "blob", "tree", "commit", "new ref"]) {
      const g = fakeGitHub();
      g.fail({ at, throws: true });
      expect(await g.images.write(REPO, 7, FILES, "m")).toEqual({
        written: false,
        reason: "GitHub could not be reached for the images",
      });
    }
    const g = fakeGitHub();
    await g.images.write(REPO, 7, FILES, "m");
    g.fail({ at: "ref move", throws: true });
    expect(await g.images.write(REPO, 7, FILES, "m")).toEqual({
      written: false,
      reason: "GitHub could not be reached for the images",
    });
  });
});

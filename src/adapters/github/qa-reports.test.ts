// Seam: the QA App's report tokens and its two posts (unit with fakes, D-160, D-513). A QA App key
// is generated when the test runs, and fake HTTP ports stand in for GitHub with synthetic answers.
// The tokens: the QA App finds its installation, then mints for the one repository with exactly
// `checks: write` for the check or `pull_requests: write` for the comment (D-522); a repository outside
// `didi-build` is refused before anything is signed or sent. The posts: the exact paths and
// bodies, 201 as posted, and every refusal a fixed reason, never an error. No network, no real key
// or token.
import { describe, expect, it } from "vitest";

import { testAppKey } from "../../../test/github-app-key-fixture.ts";
import type { QaCheck } from "../../core/qa-report.ts";
import { createGitHubAppJwt } from "./app-jwt.ts";
import type { GitHubPostHttp, GitHubPostRequest } from "./post-http.ts";
import { createQaReportTokens, type QaReportTokens } from "./qa-report-tokens.ts";
import { createGitHubQaReports } from "./qa-reports.ts";
import type { GitHubGetRequest, GitHubHttp } from "./runner-app-tokens.ts";

const NOW = Date.UTC(2026, 11, 2, 2, 30, 0);
const TOKEN = "fake-qa-report-token-not-real";
const INSTALLATION = 77003;
const REPO = "didi-build/form-trial";
const KEY = testAppKey();

const bytes = (body: unknown) =>
  new TextEncoder().encode(typeof body === "string" ? body : JSON.stringify(body));

function tokenFakes(permissions: Record<string, string>) {
  const gets: GitHubGetRequest[] = [];
  const posts: GitHubPostRequest[] = [];
  const http: GitHubHttp = {
    async get(request) {
      gets.push(structuredClone(request));
      return {
        status: 200,
        body: bytes({ id: INSTALLATION, account: { login: "didi-build" } }),
      };
    },
  };
  const post: GitHubPostHttp = {
    async post(request) {
      posts.push(structuredClone(request));
      return {
        status: 201,
        body: bytes({
          token: TOKEN,
          expires_at: "2026-12-02T03:30:00Z",
          permissions: { ...permissions, metadata: "read" },
          repository_selection: "selected",
          repositories: [{ name: "form-trial", full_name: REPO }],
        }),
      };
    },
  };
  const jwt = createGitHubAppJwt({
    role: "qa",
    appId: 2003,
    privateKeyPem: KEY.privateKeyPem,
    clock: { now: () => new Date(NOW) },
  });
  return { tokens: createQaReportTokens({ appJwt: jwt, http, post }), gets, posts };
}

describe("the QA App's report tokens (unit with fakes, D-513)", () => {
  it.each([
    ["check", { checks: "write" }],
    ["comment", { pull_requests: "write" }],
  ] as const)(
    "the %s's token: the QA App finds its installation, then mints for the one repository with exactly that permission",
    async (post, permissions) => {
      const f = tokenFakes(permissions);
      expect(await f.tokens.mint(REPO, post)).toBe(TOKEN);
      expect(f.gets.map((g) => g.path)).toEqual([
        "/repos/didi-build/form-trial/installation",
      ]);
      expect(f.posts.map((p) => [p.path, JSON.stringify(p.body)])).toEqual([
        [
          `/app/installations/${INSTALLATION}/access_tokens`,
          JSON.stringify({ repositories: ["form-trial"], permissions }),
        ],
      ]);
    },
  );

  it("refuses a repository outside didi-build before anything is signed or sent", async () => {
    const f = tokenFakes({ checks: "write" });
    await expect(f.tokens.mint("someone/form-trial", "check")).rejects.toThrow(
      "The QA App's report token is only for a repository of didi-build",
    );
    expect(f.gets).toEqual([]);
    expect(f.posts).toEqual([]);
  });
});

const CHECK: QaCheck = {
  name: "QA",
  headSha: "a".repeat(40),
  conclusion: "failure",
  title: "QA: fail on aaaaaaa (round 2)",
  summary: "QA found 1 blocking problem:",
  annotations: [{ path: "src/a.ts", startLine: 3, endLine: 5, message: "wrong" }],
};

function postFakes(status: number, mint: QaReportTokens["mint"] = async () => TOKEN) {
  const minted: string[] = [];
  const posts: GitHubPostRequest[] = [];
  const reports = createGitHubQaReports({
    tokens: {
      mint: async (repo, what) => {
        minted.push(what);
        return mint(repo, what);
      },
    },
    post: {
      async post(request) {
        posts.push(structuredClone(request));
        return { status, body: bytes({}) };
      },
    },
  });
  return { reports, minted, posts };
}

describe("the QA App's two posts on the pull request (unit with fakes, D-160, D-513)", () => {
  it("creates the QA check run on the commit, completed, with each finding as a failure annotation", async () => {
    const f = postFakes(201);
    expect(await f.reports.postCheck(REPO, CHECK)).toEqual({ posted: true });
    expect(f.minted).toEqual(["check"]);
    expect(f.posts).toEqual([
      {
        path: "/repos/didi-build/form-trial/check-runs",
        token: TOKEN,
        maxBytes: 256 * 1024,
        body: {
          name: "QA",
          head_sha: "a".repeat(40),
          status: "completed",
          conclusion: "failure",
          output: {
            title: "QA: fail on aaaaaaa (round 2)",
            summary: "QA found 1 blocking problem:",
            annotations: [
              {
                path: "src/a.ts",
                start_line: 3,
                end_line: 5,
                annotation_level: "failure",
                message: "wrong",
              },
            ],
          },
        },
      },
    ]);
  });

  it("posts the comment in the pull request's conversation, with the comment's own token", async () => {
    const f = postFakes(201);
    expect(await f.reports.postComment(REPO, 12, "**QA: pass**")).toEqual({
      posted: true,
    });
    expect(f.minted).toEqual(["comment"]);
    expect(f.posts.map((p) => [p.path, p.body])).toEqual([
      ["/repos/didi-build/form-trial/issues/12/comments", { body: "**QA: pass**" }],
    ]);
  });

  it("answers every refusal with a fixed reason, never an error and never GitHub's text", async () => {
    expect(await postFakes(403).reports.postCheck(REPO, CHECK)).toEqual({
      posted: false,
      reason: "GitHub answered the check with 403",
    });
    const refused = postFakes(201, async () => {
      throw new Error("a mint error naming nothing useful");
    });
    expect(await refused.reports.postComment(REPO, 12, "x")).toEqual({
      posted: false,
      reason: "the QA App's comment token was refused",
    });
    expect(refused.posts).toEqual([]);
    const outside = postFakes(201);
    expect(await outside.reports.postCheck("someone/else", CHECK)).toEqual({
      posted: false,
      reason: "not a repository of didi-build",
    });
    expect(await outside.reports.postComment(REPO, 0, "x")).toEqual({
      posted: false,
      reason: "not a pull request number",
    });
    expect(outside.minted).toEqual([]);
  });
});

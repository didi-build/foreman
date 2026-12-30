// What GitHub says about a repository's health (ADR 0140, D-662, D-663): the core's
// `RepositoryHealth` over the runner App's read tokens, one repository and one permission each.
//
// - `openPulls`: `GET /repos/{repo}/pulls?state=open&sort=created&direction=asc`,
//   `pull_requests: read`, the 100 oldest.
// - `securityHoles`: `GET /repos/{repo}/dependabot/alerts`, `vulnerability_alerts: read`, the open
//   ones that are high or critical and in what the project ships.
// - `codeFindings`: `GET /repos/{repo}/code-scanning/alerts`, `security_events: read`, the open
//   ones that are high or critical, or errors where the rule has no such level.
//
// A count stops at 100, one page. The last two are null when GitHub does not look: the App may not
// ask yet (the mint answers 422), the repository has it off (403), or no scan ran so far (404).
// Any other answer throws, naming the step and GitHub's status, never a token or a body.
import type { OpenPull, RepositoryHealth } from "../../core/project-health.ts";
import {
  GitHubReadError,
  type GitHubHttp,
  type RunnerAppTokens,
  type RunnerReadPermission,
} from "./runner-app-tokens.ts";
import { RunnerAppTokenError } from "./runner-read-tokens.ts";

const PAGE_SIZE = 100;
const MAX_PAGE_BYTES = 16 * 1024 * 1024;
const SERIOUS = ["high", "critical"];

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function createGitHubRepositoryHealth({
  tokens,
  http,
}: {
  tokens: RunnerAppTokens;
  http: GitHubHttp;
}): RepositoryHealth {
  /** One page of a list, or why GitHub gave none. */
  async function list(
    repo: string,
    permission: RunnerReadPermission,
    path: string,
    what: string,
  ): Promise<{ status: number; items: Fields[]; message: string }> {
    const token = await tokens.mint({ repository: repo, permission });
    const answer = await http.get({
      path: `/repos/${repo}/${path}&per_page=${PAGE_SIZE}`,
      token,
      accept: "json",
      maxBytes: MAX_PAGE_BYTES,
    });
    let body: unknown;
    try {
      body = JSON.parse(Buffer.from(answer.body).toString("utf8"));
    } catch {
      throw new GitHubReadError(`the ${what} answer (${answer.status}) is not JSON`);
    }
    if (answer.status !== 200) {
      const message = isObject(body) ? body.message : undefined;
      return {
        status: answer.status,
        items: [],
        message: typeof message === "string" ? message : "",
      };
    }
    if (!Array.isArray(body) || !body.every(isObject)) throw malformed(what);
    return { status: 200, items: body, message: "" };
  }

  /** The alerts `isSerious` keeps, or null when GitHub does not look for them. */
  async function countAlerts(
    repo: string,
    permission: RunnerReadPermission,
    path: string,
    what: string,
    isSerious: (alert: Fields) => boolean,
  ): Promise<number | null> {
    let answer;
    try {
      answer = await list(repo, permission, path, what);
    } catch (error) {
      if (error instanceof RunnerAppTokenError && error.status === 422) return null;
      throw error;
    }
    const { status, items, message } = answer;
    // GitHub answers 403 for its limits too, which say nothing about the repository.
    const isOff = status === 404 || (status === 403 && !/rate limit/i.test(message));
    if (isOff) return null;
    if (status !== 200) throw failed(what, status);
    return items.filter(isSerious).length;
  }

  return {
    async openPulls(repo) {
      const what = "open pull requests";
      const { status, items } = await list(
        repo,
        "pull_requests",
        "pulls?state=open&sort=created&direction=asc",
        what,
      );
      if (status !== 200) throw failed(what, status);
      return items.map((item) => readPull(item, repo) ?? fail(malformed(what)));
    },

    securityHoles: (repo) =>
      countAlerts(
        repo,
        "vulnerability_alerts",
        `dependabot/alerts?state=open&severity=${SERIOUS.join(",")}&scope=runtime`,
        "known holes",
        () => true,
      ),

    codeFindings: (repo) =>
      countAlerts(
        repo,
        "security_events",
        "code-scanning/alerts?state=open",
        "code scan's findings",
        ({ rule }) => {
          if (!isObject(rule)) throw malformed("code scan's findings");
          const level = rule.security_severity_level;
          return typeof level === "string"
            ? SERIOUS.includes(level)
            : rule.severity === "error";
        },
      ),
  };
}

const failed = (what: string, status: number) =>
  new GitHubReadError(`listing the ${what} failed with ${status}`);
const malformed = (what: string) =>
  new GitHubReadError(`the ${what} answer is malformed`);
const fail = (error: Error): never => {
  throw error;
};

/** Null when it is not a pull request as GitHub answers it. */
function readPull(raw: Fields, repo: string): OpenPull | null {
  const { number, title, draft, head, user, created_at: createdAt } = raw;
  if (!isObject(head) || !isObject(user)) return null;
  const openedAt = new Date(typeof createdAt === "string" ? createdAt : NaN);
  if (
    !Number.isSafeInteger(number) ||
    typeof title !== "string" ||
    typeof draft !== "boolean" ||
    typeof user.login !== "string" ||
    typeof head.sha !== "string" ||
    !/^[0-9a-f]{40}$/.test(head.sha) ||
    Number.isNaN(openedAt.getTime())
  )
    return null;
  return {
    number: number as number,
    title,
    author: user.login,
    isDraft: draft,
    // The copy may have been deleted, which leaves no repository.
    isFork: !isObject(head.repo) || head.repo.full_name !== repo,
    openedAt,
    headSha: head.sha,
  };
}

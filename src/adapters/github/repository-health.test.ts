// Seam: what GitHub's lists say about a repository's health (unit with fakes, ADR 0140, D-663). Fake
// token and HTTP ports record each mint and request, with synthetic answers in GitHub's shape. No
// network, no real token.
import { describe, expect, it } from "vitest";

import { createGitHubRepositoryHealth } from "./repository-health.ts";
import type { RunnerAppTokenRequest } from "./runner-app-tokens.ts";
import { RunnerAppTokenError } from "./runner-read-tokens.ts";

const REPO = "didi-build/notes";
const TOKEN = "fake-read-token-not-real";

function setup(status: number, body: unknown, mintStatus?: number) {
  const mints: RunnerAppTokenRequest[] = [];
  const paths: string[] = [];
  const health = createGitHubRepositoryHealth({
    tokens: {
      async mint(request) {
        mints.push(request);
        if (mintStatus !== undefined)
          throw new RunnerAppTokenError("GitHub refused the token", mintStatus);
        return TOKEN;
      },
    },
    http: {
      async get({ path, token }) {
        expect(token).toBe(TOKEN);
        paths.push(path);
        const text = typeof body === "string" ? body : JSON.stringify(body);
        return { status, body: new TextEncoder().encode(text) };
      },
    },
  });
  return { health, mints, paths };
}

const pull = (over: object = {}) => ({
  number: 35,
  title: "Bump four packages",
  draft: false,
  created_at: "2026-12-20T15:43:11Z",
  user: { login: "dependabot[bot]" },
  head: { sha: "a".repeat(40), repo: { full_name: REPO } },
  ...over,
});

describe("open pull requests (unit with fakes)", () => {
  it("reads one page, the oldest first, with a token for pull requests only", async () => {
    const head = { sha: "b".repeat(40), repo: { full_name: "someone/notes" } };
    const gone = { sha: "c".repeat(40), repo: null };
    const { health, mints, paths } = setup(200, [
      pull(),
      pull({ number: 36, head }),
      pull({ number: 37, head: gone, draft: true }),
    ]);
    const read = await health.openPulls(REPO);
    expect(read[0]).toEqual({
      number: 35,
      title: "Bump four packages",
      author: "dependabot[bot]",
      isDraft: false,
      isFork: false,
      openedAt: new Date("2026-12-20T15:43:11Z"),
      headSha: "a".repeat(40),
    });
    expect(read.map(({ isFork }) => isFork)).toEqual([false, true, true]);
    expect(read[2]?.isDraft).toBe(true);
    expect(mints).toEqual([{ repository: REPO, permission: "pull_requests" }]);
    expect(paths).toEqual([
      `/repos/${REPO}/pulls?state=open&sort=created&direction=asc&per_page=100`,
    ]);
  });

  it.each([
    ["another shape", 200, {}, /malformed/],
    ["a pull request with no commit", 200, [pull({ head: {} })], /malformed/],
    ["a pull request with no time", 200, [pull({ created_at: "soon" })], /malformed/],
    ["no JSON", 200, "<html>", /not JSON/],
    ["a refusal", 404, { message: TOKEN }, /failed with 404/],
  ])("throws on %s", async (_what, status, body, message) => {
    const error = await setup(status, body)
      .health.openPulls(REPO)
      .catch((e: unknown) => e);
    expect((error as Error).message).toMatch(message);
    expect((error as Error).message).not.toContain(TOKEN);
  });
});

describe("security holes and code findings (unit with fakes)", () => {
  it("counts the serious holes in what the project ships", async () => {
    const { health, mints, paths } = setup(200, [{ number: 1 }, { number: 2 }]);
    expect(await health.securityHoles(REPO)).toBe(2);
    expect(mints).toEqual([{ repository: REPO, permission: "vulnerability_alerts" }]);
    expect(paths).toEqual([
      `/repos/${REPO}/dependabot/alerts?state=open&severity=high,critical&scope=runtime&per_page=100`,
    ]);
  });

  it("counts the serious findings, and errors where the rule has no level", async () => {
    const { health, mints } = setup(200, [
      { rule: { security_severity_level: "critical", severity: "warning" } },
      { rule: { security_severity_level: "high", severity: "error" } },
      { rule: { security_severity_level: "medium", severity: "error" } },
      { rule: { security_severity_level: null, severity: "error" } },
      { rule: { severity: "note" } },
    ]);
    expect(await health.codeFindings(REPO)).toBe(3);
    expect(mints).toEqual([{ repository: REPO, permission: "security_events" }]);
  });

  it.each(["securityHoles", "codeFindings"] as const)(
    "%s is unknown when GitHub does not look, and zero when it found nothing",
    async (read) => {
      const off = { message: "Dependabot alerts are disabled for this repository." };
      expect(await setup(403, off).health[read](REPO)).toBeNull();
      expect(
        await setup(404, { message: "no analysis found" }).health[read](REPO),
      ).toBe(null);
      // The runner App may not ask yet.
      expect(await setup(200, [], 422).health[read](REPO)).toBeNull();
      expect(await setup(200, []).health[read](REPO)).toBe(0);
    },
  );

  it.each(["securityHoles", "codeFindings"] as const)(
    "%s throws on any other answer",
    async (read) => {
      const limit = { message: "API rate limit exceeded for installation" };
      await expect(setup(403, limit).health[read](REPO)).rejects.toThrow("with 403");
      await expect(setup(500, {}).health[read](REPO)).rejects.toThrow("with 500");
      await expect(setup(200, [], 401).health[read](REPO)).rejects.toThrow("refused");
    },
  );
});

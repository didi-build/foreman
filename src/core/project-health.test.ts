// Seam: which facts about a repository are stored (ADR 0140, D-662), with the memory store and fake
// GitHub ports. Made-up data only.
import { describe, expect, it } from "vitest";

import type { CheckRun } from "./github.ts";
import {
  MAX_HEALTH_PULLS,
  saveProjectHealth,
  type OpenPull,
  type ProjectHealthDeps,
  type RepositoryHealth,
} from "./project-health.ts";
import type { Closure, Project, ProjectHealth } from "./store.ts";

const NOW = new Date("2026-12-30T10:00:00Z");
const MAIN = "a".repeat(40);
const OPENED = "2026-12-20T15:43:11.000Z";

const pull = (number: number, over: Partial<OpenPull> = {}): OpenPull => ({
  number,
  title: `Update ${number}`,
  author: "dependabot[bot]",
  isDraft: false,
  isFork: false,
  openedAt: new Date(OPENED),
  headSha: String(number).padStart(40, "0"),
  ...over,
});

const check = (conclusion: string | null, over: Partial<CheckRun> = {}): CheckRun =>
  ({
    id: 1,
    name: "check",
    status: conclusion === null ? "in_progress" : "completed",
    conclusion,
    appSlug: "github-actions",
    ...over,
  }) as CheckRun;

function setup({
  repositoryHealth = {},
  checks = {},
  slugs = ["notes"],
  archived = [],
}: {
  repositoryHealth?: Partial<RepositoryHealth>;
  checks?: Record<string, CheckRun[]>;
  slugs?: string[];
  archived?: string[];
} = {}) {
  const saved: ProjectHealth[] = [];
  const deps: ProjectHealthDeps = {
    store: {
      listProjects: async () => slugs.map((slug) => ({ id: slug, slug }) as Project),
      listClosures: async () =>
        archived.map((projectId) => ({ workId: null, projectId }) as Closure),
      listEdges: async () => [],
      saveProjectHealth: async (health) => void saved.push(health),
    },
    clock: { now: () => NOW },
    github: {
      getBranchHead: async () => MAIN,
      listCheckRuns: async (_repo, sha) => checks[sha] ?? [],
    },
    repositoryHealth: {
      openPulls: async () => [],
      securityHoles: async () => 0,
      codeFindings: async () => 0,
      ...repositoryHealth,
    },
    runnerAppSlug: "foreman-runner",
    appLogins: ["foreman-developer[bot]"],
  };
  return { deps, saved };
}

describe("the projects' health (unit)", () => {
  it("stores main's checks, the pull requests and the counts", async () => {
    const pulls = [
      pull(36, { openedAt: new Date("2026-12-21T00:00:00Z") }),
      pull(35),
      pull(40, { author: "didi", openedAt: new Date("2026-12-22T00:00:00Z") }),
    ];
    const { deps, saved } = setup({
      repositoryHealth: {
        openPulls: async () => pulls,
        securityHoles: async () => 2,
        codeFindings: async () => null,
      },
      checks: {
        [MAIN]: [check("success"), check("skipped", { id: 2 })],
        [pull(35).headSha]: [check("success"), check("failure", { id: 2 })],
        [pull(36).headSha]: [check("success")],
        [pull(40).headSha]: [check(null)],
      },
    });
    expect(await saveProjectHealth(deps)).toEqual([]);
    const facts = { isUpdate: true, openedAt: OPENED };
    expect(saved).toEqual([
      {
        projectId: "notes",
        mainPasses: true,
        pullRequests: [
          { ...facts, number: 35, title: "Update 35", passes: false },
          {
            number: 36,
            title: "Update 36",
            isUpdate: true,
            openedAt: "2026-12-21T00:00:00.000Z",
            passes: true,
          },
          {
            number: 40,
            title: "Update 40",
            isUpdate: false,
            openedAt: "2026-12-22T00:00:00.000Z",
            passes: null,
          },
        ],
        securityHoles: 2,
        codeFindings: null,
        readAt: NOW,
      },
    ]);
  });

  it("leaves out drafts, forks and the pull requests of a plan", async () => {
    const { deps, saved } = setup({
      repositoryHealth: {
        openPulls: async () => [
          pull(1, { isDraft: true }),
          pull(2, { isFork: true, title: "Click here" }),
          pull(3, { author: "foreman-developer[bot]" }),
          pull(4),
        ],
      },
    });
    await saveProjectHealth(deps);
    expect(saved[0]?.pullRequests.map(({ number }) => number)).toEqual([4]);
  });

  it("reads the checks of a bounded number of pull requests, the oldest", async () => {
    const pulls = Array.from({ length: MAX_HEALTH_PULLS + 5 }, (_, i) =>
      pull(i + 1, { openedAt: new Date(NOW.getTime() - i * 1000) }),
    );
    const { deps, saved } = setup({
      repositoryHealth: { openPulls: async () => pulls },
    });
    await saveProjectHealth(deps);
    expect(saved[0]?.pullRequests).toHaveLength(MAX_HEALTH_PULLS);
    expect(saved[0]?.pullRequests[0]?.number).toBe(MAX_HEALTH_PULLS + 5);
  });

  it("does not know about a main with no commit or no finished checks", async () => {
    const { deps, saved } = setup({
      checks: { [MAIN]: [check("success"), check(null)] },
    });
    await saveProjectHealth(deps);
    await saveProjectHealth({
      ...deps,
      github: { ...deps.github, getBranchHead: async () => null },
    });
    expect(saved.map(({ mainPasses }) => mainPasses)).toEqual([null, null]);
  });

  it("skips an archived project, and one that cannot be read hides no other", async () => {
    const { deps, saved } = setup({
      slugs: ["old", "broken", "notes"],
      archived: ["old"],
      repositoryHealth: {
        openPulls: async (repo) => {
          if (repo === "didi-build/broken") throw new Error("GitHub answered 503");
          return [];
        },
      },
    });
    expect(await saveProjectHealth(deps)).toEqual([
      "the health of broken could not be read: GitHub answered 503",
    ]);
    expect(saved.map(({ projectId }) => projectId)).toEqual(["notes"]);
  });

  it("does not throw when the projects cannot be listed", async () => {
    const { deps } = setup();
    const store = {
      ...deps.store,
      listProjects: () => Promise.reject(new Error("no database")),
    };
    expect(await saveProjectHealth({ ...deps, store })).toEqual([
      "the projects' health could not be read: no database",
    ]);
  });
});

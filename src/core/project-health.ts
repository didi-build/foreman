// What needs a look in each project's repository, for the tiles on the app's Work page (ADR 0140,
// D-662). The reconcile flow calls `saveProjectHealth`, which reads GitHub and keeps one row per
// project. It only reads: nothing here starts, merges or fixes anything.
import { readSetAsides } from "./closures.ts";
import type { GitHub } from "./github.ts";
import { conclude } from "./github-ingest.ts";
import type { Clock } from "./library.ts";
import { projectRepository } from "./project-repository.ts";
import type { HealthPullRequest, Project, ProjectHealth, StoreOps } from "./store.ts";

const MAIN_BRANCH = "main";

/** The most pull requests of one project whose checks are read, oldest first. */
export const MAX_HEALTH_PULLS = 30;

/** Opens grouped version updates in every repository made from Launchpad. */
const UPDATES_AUTHOR = "dependabot[bot]";

export interface OpenPull {
  number: number;
  title: string;
  author: string;
  isDraft: boolean;
  /** From a copy of the repository, which anyone can make. */
  isFork: boolean;
  openedAt: Date;
  headSha: string;
}

/** What the health of a repository needs from GitHub and no other part of the runner reads. */
export interface RepositoryHealth {
  openPulls(repo: string): Promise<OpenPull[]>;
  /** The serious known holes in what the project ships. Null when GitHub does not look for them. */
  securityHoles(repo: string): Promise<number | null>;
  /** The serious findings of the code scan. Null when there is no scan. */
  codeFindings(repo: string): Promise<number | null>;
}

export interface ProjectHealthDeps {
  store: Pick<
    StoreOps,
    "listProjects" | "listClosures" | "listEdges" | "saveProjectHealth"
  >;
  clock: Clock;
  github: Pick<GitHub, "getBranchHead" | "listCheckRuns">;
  repositoryHealth: RepositoryHealth;
  runnerAppSlug: string;
  /** The factory Apps' logins. Their pull requests belong to a plan, which the app shows. */
  appLogins: readonly string[];
}

/**
 * Reads and stores the health of every project that is not archived. Returns the projects that
 * could not be read, each with why: they keep what was stored before, and the others go on.
 */
export async function saveProjectHealth(deps: ProjectHealthDeps): Promise<string[]> {
  try {
    const setAsides = await readSetAsides(deps.store);
    const projects = (await deps.store.listProjects()).filter(
      ({ id }) => !setAsides.hasProject(id),
    );
    // Together: Windmill counts the seconds a flow takes.
    const problems = await Promise.all(
      projects.map(async (project) => {
        try {
          await deps.store.saveProjectHealth(await readHealth(deps, project));
          return [];
        } catch (error) {
          return [problemOf(`the health of ${project.slug}`, error)];
        }
      }),
    );
    return problems.flat();
  } catch (error) {
    return [problemOf("the projects' health", error)];
  }
}

const problemOf = (what: string, error: unknown): string =>
  `${what} could not be read: ${error instanceof Error ? error.message : String(error)}`;

async function readHealth(
  deps: ProjectHealthDeps,
  { id, slug }: Pick<Project, "id" | "slug">,
): Promise<ProjectHealth> {
  const repo = projectRepository(slug);
  const { repositoryHealth: health } = deps;
  const [mainPasses, pullRequests, securityHoles, codeFindings] = await Promise.all([
    deps.github
      .getBranchHead(repo, MAIN_BRANCH)
      .then((sha) => (sha === null ? null : checksPass(deps, repo, sha))),
    readPulls(deps, repo),
    health.securityHoles(repo),
    health.codeFindings(repo),
  ]);
  return {
    projectId: id,
    mainPasses,
    pullRequests,
    securityHoles,
    codeFindings,
    readAt: deps.clock.now(),
  };
}

/** Null while a check runs, and for a commit with no checks. */
async function checksPass(
  { github, runnerAppSlug }: ProjectHealthDeps,
  repo: string,
  sha: string,
): Promise<boolean | null> {
  const result = conclude(await github.listCheckRuns(repo, sha), runnerAppSlug);
  return result === null ? null : result.conclusion === "success";
}

async function readPulls(
  deps: ProjectHealthDeps,
  repo: string,
): Promise<HealthPullRequest[]> {
  const waiting = (await deps.repositoryHealth.openPulls(repo))
    // Anyone can open a pull request from a fork, and its title would reach the app.
    .filter(
      ({ author, isDraft, isFork }) =>
        !isDraft && !isFork && !deps.appLogins.includes(author),
    )
    .sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime())
    .slice(0, MAX_HEALTH_PULLS);
  return Promise.all(
    waiting.map(async ({ number, title, author, openedAt, headSha }) => ({
      number,
      title,
      isUpdate: author === UPDATES_AUTHOR,
      openedAt: openedAt.toISOString(),
      passes: await checksPass(deps, repo, headSha),
    })),
  );
}

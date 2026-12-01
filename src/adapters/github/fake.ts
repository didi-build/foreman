// A fake GitHub for every test (ADR 0113 section 7, D-178): pull requests, check runs, changed
// files, a pull request's change at a head (D-431), workflow runs and their jobs (D-354),
// mergeability and a commit history held in memory, a squash merge that behaves like
// GitHub's (it refuses a head that moved, a PR GitHub cannot merge and a PR that is not open), a
// compare that walks the history it was given (D-225), plus builders for webhook
// payloads in GitHub's shape (only the fields ingestion reads). Signatures use the real HMAC
// check, so tests sign deliveries for real.
import type {
  CheckRun,
  CommitRelation,
  ComparedPaths,
  PullRequest,
  PullRequestChange,
  WorkflowJob,
  WorkflowRun,
} from "../../core/github.ts";
import type { GitHubAdapter } from "./adapter.ts";
import { signWebhook, verifyWebhookSignature } from "./signature.ts";

export interface FakeGitHub extends GitHubAdapter {
  /** Adds or replaces a pull request. */
  putPullRequest(pr: PullRequest): void;
  /** Moves a PR's head to a new commit, as a push to its branch does. */
  pushHead(repo: string, number: number, sha: string): void;
  merge(repo: string, number: number, mergeCommitSha: string): void;
  setCheckRuns(repo: string, sha: string, runs: CheckRun[]): void;
  setChangedPaths(repo: string, number: number, paths: string[]): void;
  /**
   * A PR's commits for `listPathCommits` (D-503), each with the paths it changed, in the PR's
   * order. A PR never set has none.
   */
  setPullCommits(
    repo: string,
    number: number,
    commits: { sha: string; authorEmail: string | null; paths: string[] }[],
  ): void;
  /**
   * What `readChange` gives for a PR at a head commit (D-431), or the error it throws, as a read
   * GitHub refused would. A pair never set gives a change with no files.
   */
  setChange(
    repo: string,
    number: number,
    headSha: string,
    change: PullRequestChange | Error,
  ): void;
  /** Each `readChange` call, in order, for tests that check the head it was pinned to. */
  readonly changeReads: readonly { repo: string; number: number; headSha: string }[];
  /**
   * What GitHub lists for a workflow file's runs on a commit, exactly as given, so a test can make
   * GitHub answer with a run the core must refuse (another workflow, a fork, another commit).
   */
  setWorkflowRuns(
    repo: string,
    workflowFile: string,
    sha: string,
    runs: WorkflowRun[],
  ): void;
  /** The jobs of a workflow run's latest attempt. */
  setWorkflowJobs(repo: string, runId: number, jobs: WorkflowJob[]): void;
  /** What GitHub reports as the PR's mergeable state. A PR starts as `true` (no conflict). */
  setMergeable(repo: string, number: number, mergeable: boolean | null): void;
  /**
   * Adds a commit with its parents, for the compare. A commit never added has no history, so it
   * is `diverged` from every other commit.
   */
  putCommit(repo: string, sha: string, parents: string[]): void;
  /** Points a branch at a commit. A branch never set does not exist. */
  setBranchHead(repo: string, branch: string, sha: string): void;
  /**
   * The files GitHub's compare lists from `base` to `head` (D-388), and whether that list is
   * complete. A pair never set lists no file.
   */
  setComparedPaths(
    repo: string,
    base: string,
    head: string,
    paths: string[],
    complete?: boolean,
  ): void;
  /** Squash merges the fake performed, in order. A refused merge is not listed. */
  readonly merges: readonly { repo: string; number: number; headSha: string }[];
  /** Signs a body with the fake's webhook secret, as GitHub would. */
  sign(body: string): string;
  /** How many read calls were made, for tests that expect none. */
  readonly reads: number;
}

const prKey = (repo: string, number: number): string => `${repo}#${number}`;

/** The merge base of a change never set: a fake commit of 40 hex digits. */
export const FAKE_MERGE_BASE = "e".repeat(40);

export function createFakeGitHub(options: { webhookSecret: string }): FakeGitHub {
  const pulls = new Map<string, PullRequest>();
  const checks = new Map<string, CheckRun[]>();
  const paths = new Map<string, string[]>();
  const pullCommits = new Map<
    string,
    { sha: string; authorEmail: string | null; paths: string[] }[]
  >();
  const workflowRuns = new Map<string, WorkflowRun[]>();
  const workflowJobs = new Map<string, WorkflowJob[]>();
  const mergeable = new Map<string, boolean | null>();
  const merges: { repo: string; number: number; headSha: string }[] = [];
  const parentsOf = new Map<string, string[]>();
  const branchHeads = new Map<string, string>();
  const compared = new Map<string, { paths: string[]; complete: boolean }>();
  const changes = new Map<string, PullRequestChange | Error>();
  const changeReads: { repo: string; number: number; headSha: string }[] = [];
  let reads = 0;

  function relation(repo: string, base: string, head: string): CommitRelation {
    if (base === head) return "identical";
    if (reaches(repo, head, base)) return "ahead";
    if (reaches(repo, base, head)) return "behind";
    return "diverged";
  }

  /** Whether `ancestor` is reachable from `sha` through the parents the fake was given. */
  function reaches(repo: string, sha: string, ancestor: string): boolean {
    const seen = new Set<string>();
    const stack = [sha];
    while (stack.length > 0) {
      const next = stack.pop() ?? "";
      if (next === ancestor) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(...(parentsOf.get(`${repo}@${next}`) ?? []));
    }
    return false;
  }

  const pull = (repo: string, number: number): PullRequest => {
    const pr = pulls.get(prKey(repo, number));
    if (!pr) throw new Error(`fake GitHub has no pull request ${prKey(repo, number)}`);
    return pr;
  };

  return {
    verifyWebhookSignature: (rawBody, header) =>
      verifyWebhookSignature(options.webhookSecret, rawBody, header),
    sign: (body) => signWebhook(options.webhookSecret, body),
    get reads() {
      return reads;
    },
    get merges() {
      return merges.map((m) => ({ ...m }));
    },
    get changeReads() {
      return changeReads.map((r) => ({ ...r }));
    },

    async getPullRequest(repo, number) {
      reads++;
      const pr = pulls.get(prKey(repo, number));
      return pr ? structuredClone(pr) : null;
    },
    async listChangedPaths(repo, number) {
      reads++;
      return [...(paths.get(prKey(repo, number)) ?? [])];
    },
    async listPathCommits(repo, number, _headSha, asked) {
      reads++;
      return (pullCommits.get(prKey(repo, number)) ?? [])
        .filter((c) => c.paths.some((p) => asked.includes(p)))
        .map(({ sha, authorEmail }) => ({ sha, authorEmail }));
    },
    async readChange(repo, number, headSha) {
      reads++;
      changeReads.push({ repo, number, headSha });
      const change = changes.get(`${prKey(repo, number)}@${headSha}`);
      if (change instanceof Error) throw change;
      return change
        ? structuredClone(change)
        : { headSha, mergeBaseSha: FAKE_MERGE_BASE, files: [], complete: true };
    },
    async listCheckRuns(repo, sha) {
      reads++;
      return structuredClone(checks.get(`${repo}@${sha}`) ?? []);
    },
    async listWorkflowRuns(repo, workflowFile, sha) {
      reads++;
      return structuredClone(workflowRuns.get(`${repo}:${workflowFile}@${sha}`) ?? []);
    },
    async listWorkflowJobs(repo, runId) {
      reads++;
      return structuredClone(workflowJobs.get(`${repo}:${runId}`) ?? []);
    },
    async listOpenPullRequests(repo) {
      reads++;
      return [...pulls.values()]
        .filter((pr) => pr.repo === repo && pr.state === "open")
        .map((pr) => structuredClone(pr));
    },

    async getBranchHead(repo, branch) {
      reads++;
      return branchHeads.get(`${repo}#${branch}`) ?? null;
    },
    async compareCommits(repo, base, head): Promise<CommitRelation> {
      reads++;
      return relation(repo, base, head);
    },
    async listComparedPaths(repo, base, head): Promise<ComparedPaths> {
      reads++;
      const listed = compared.get(`${repo}:${base}...${head}`);
      return {
        relation: relation(repo, base, head),
        paths: [...(listed?.paths ?? [])],
        complete: listed?.complete ?? true,
      };
    },

    async getMergeability(repo, number) {
      reads++;
      const pr = pulls.get(prKey(repo, number));
      if (!pr) return null;
      const key = prKey(repo, number);
      return {
        headSha: pr.headSha,
        mergeable: mergeable.has(key) ? (mergeable.get(key) ?? null) : true,
      };
    },
    async squashMerge(repo, number, expectedHeadSha) {
      const pr = pull(repo, number);
      const key = prKey(repo, number);
      if (pr.state !== "open" || pr.merged)
        return { merged: false, reason: "not_open" };
      if (pr.headSha !== expectedHeadSha)
        return { merged: false, reason: "head_changed" };
      if (mergeable.has(key) && mergeable.get(key) === false) {
        return { merged: false, reason: "not_mergeable" };
      }
      merges.push({ repo, number, headSha: expectedHeadSha });
      // A merge commit sha of the fake's own: 40 hex digits, one per merge.
      const mergeCommitSha = merges.length.toString(16).padStart(40, "d");
      Object.assign(pr, { state: "closed", merged: true, mergeCommitSha });
      return { merged: true, mergeCommitSha };
    },

    putPullRequest(pr) {
      pulls.set(prKey(pr.repo, pr.number), structuredClone(pr));
    },
    pushHead(repo, number, sha) {
      pull(repo, number).headSha = sha;
    },
    merge(repo, number, mergeCommitSha) {
      Object.assign(pull(repo, number), {
        state: "closed",
        merged: true,
        mergeCommitSha,
      });
    },
    setCheckRuns(repo, sha, runs) {
      checks.set(`${repo}@${sha}`, structuredClone(runs));
    },
    setChangedPaths(repo, number, list) {
      paths.set(prKey(repo, number), [...list]);
    },
    setPullCommits(repo, number, list) {
      pullCommits.set(prKey(repo, number), structuredClone(list));
    },
    setChange(repo, number, headSha, change) {
      changes.set(
        `${prKey(repo, number)}@${headSha}`,
        change instanceof Error ? change : structuredClone(change),
      );
    },
    setWorkflowRuns(repo, workflowFile, sha, runs) {
      workflowRuns.set(`${repo}:${workflowFile}@${sha}`, structuredClone(runs));
    },
    setWorkflowJobs(repo, runId, jobs) {
      workflowJobs.set(`${repo}:${runId}`, structuredClone(jobs));
    },
    setMergeable(repo, number, value) {
      mergeable.set(prKey(repo, number), value);
    },
    putCommit(repo, sha, parents) {
      parentsOf.set(`${repo}@${sha}`, [...parents]);
    },
    setBranchHead(repo, branch, sha) {
      branchHeads.set(`${repo}#${branch}`, sha);
    },
    setComparedPaths(repo, base, head, list, complete = true) {
      compared.set(`${repo}:${base}...${head}`, { paths: [...list], complete });
    },
  };
}

// Webhook payloads, trimmed to the fields ingestion reads plus a few it must ignore.

export function pullRequestEvent(
  action: "opened" | "reopened" | "synchronize" | "closed" | "edited",
  pr: PullRequest,
): Record<string, unknown> {
  return {
    action,
    number: pr.number,
    pull_request: {
      number: pr.number,
      state: pr.state,
      merged: pr.merged,
      merge_commit_sha: pr.mergeCommitSha,
      user: { login: pr.author },
      head: { sha: pr.headSha, ref: pr.headBranch, repo: { full_name: pr.headRepo } },
      base: { ref: "main", repo: { full_name: pr.repo } },
      body: "Text from the PR body is never read.",
    },
    repository: { full_name: pr.repo },
  };
}

export function checkCompletedEvent(
  event: "check_suite" | "workflow_run",
  repo: string,
  sha: string,
  prNumbers: number[],
): Record<string, unknown> {
  return {
    action: "completed",
    [event]: {
      head_sha: sha,
      status: "completed",
      conclusion: "success",
      pull_requests: prNumbers.map((number) => ({ number })),
    },
    repository: { full_name: repo },
  };
}

/**
 * A `deployment_status` event: one status of one deployment of `sha` to `environment`. The receiver
 * still records such a delivery, and starts nothing on it (D-356, O-116).
 */
export function deploymentStatusEvent(
  repo: string,
  sha: string,
  environment: string,
  state: string,
): Record<string, unknown> {
  return {
    action: "created",
    deployment_status: {
      state,
      environment,
      description: "Text from the status is never read.",
    },
    deployment: { id: 4100, sha, ref: "main", environment },
    repository: { full_name: repo },
  };
}

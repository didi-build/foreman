// The Designer's work, committed and pushed by plain code before the wrapper opens or updates the
// run's pull request (D-526). The Designer's instructions say to commit its work on the run's
// branch and push it with git, but a model can skip that: in the Designer model bake-off
// (2026-12-06) none of the four models tried `git commit` or `git push`, so the two that wrote
// options would have ended with the branch not on GitHub and the pages lost with the pod. So the
// wrapper saves the run's work, whatever the model remembered.
//
// What runs, in the work folder, after OpenCode ends with success and its report is not the
// stopped form (./finish.ts), first of the steps before the pull request, so the removal of the
// unpicked options (./unpicked-options.ts), the format step (./format-changes.ts), the approved
// option's restore (./approved-option.ts) and the pull request all see the run's work committed:
// 1. Only while the work folder is on the run's own branch (`not_on_run_branch` otherwise), so a
//    model that switched branches never has another branch committed to or pushed.
// 2. Everything the model left uncommitted (`git status --porcelain --untracked-files=all`):
//    `git add -A`, so the project's .gitignore and the checkout's own excludes (OpenCode's
//    folders, npm's cache and node_modules, ./repo-checkout.ts) decide what is left out, then one
//    commit with the run's own git identity (set at checkout) and the fixed message below. A
//    project's husky hook does not run for it (`HUSKY=0`): the project's CI runs its whole check
//    on the pushed head.
// 3. A push whenever the branch's head is no longer the head the run started from, so commits
//    the model made but never pushed reach GitHub too. A push of commits already there changes
//    nothing. A run that changed nothing pushes nothing (`nothing_to_save`).
//
// On the spec step (the task's `specStep`, D-535), a spec pull request changes only files under
// design/, so only those are saved: first `git reset`, which unstages whatever the model staged
// and leaves every file as it is, so neither this commit nor a later step's holds a file outside
// design/; then step 2 for design/ alone. What the model left outside design/ stays uncommitted
// and goes with the pod. In the chat item's spec run (2026-12-07) the model left half-built
// component files, and the save committed them onto the spec pull request.
//
// Every step runs with fixed arguments and no shell. Nothing here fails the run: a step that
// cannot run is reported by name, and the pull request step still says when the branch is not on
// GitHub. Output is never printed or kept.
import { passedThrough } from "../shared/environment.ts";
import { execGit, type GitRunner } from "./repo-checkout.ts";

/** The commit's message, fixed. */
export const SAVE_COMMIT_MESSAGE = "Commit the work the run left uncommitted";

/** On the spec step, the only folder saved (D-535). */
export const SPEC_STEP_FOLDER = "design/";

const FULL_SHA = /^[0-9a-f]{40}$/;

export type SaveOutcome =
  | { saved: true; committed: boolean }
  | {
      saved: false;
      reason:
        | "no_start"
        | "not_on_run_branch"
        | "unstage_failed"
        | "status_failed"
        | "nothing_to_save"
        | "commit_failed"
        | "push_failed";
    };

export interface SaveOptions {
  workDir: string;
  /** The run's branch, `foreman/<node id>`. */
  branch: string;
  /** The branch's head when the run started. */
  startSha: string;
  /** The pod's environment: PATH, the proxy variables and GITHUB_TOKEN are passed on. */
  env: NodeJS.ProcessEnv;
  /** The task's `specStep`: only files under design/ are saved (D-535). */
  specStep?: boolean;
  git?: GitRunner;
}

/** Commits what the run left uncommitted and pushes the run's branch, or says why not. */
export async function saveRunWork(options: SaveOptions): Promise<SaveOutcome> {
  const { workDir, branch, startSha } = options;
  if (!FULL_SHA.test(startSha)) return { saved: false, reason: "no_start" };
  const git = options.git ?? execGit;
  const env: NodeJS.ProcessEnv = {
    ...passedThrough(options.env),
    HOME: workDir,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    HUSKY: "0",
  };
  const run = (args: string[]) => git(args, { cwd: workDir, env });

  const current = await run(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (current.code !== 0 || current.stdout.trim() !== branch) {
    return { saved: false, reason: "not_on_run_branch" };
  }
  const only = options.specStep === true ? ["--", SPEC_STEP_FOLDER] : [];
  if (options.specStep === true) {
    const unstaged = await run(["reset", "--quiet"]);
    if (unstaged.code !== 0) return { saved: false, reason: "unstage_failed" };
  }
  const status = await run([
    "status",
    "--porcelain",
    "-z",
    "--untracked-files=all",
    ...only,
  ]);
  if (status.code !== 0) return { saved: false, reason: "status_failed" };
  const uncommitted = status.stdout !== "";
  if (uncommitted) {
    const added = await run(["add", "-A", ...only]);
    const committed =
      added.code === 0
        ? await run(["commit", "--quiet", "-m", SAVE_COMMIT_MESSAGE])
        : added;
    if (committed.code !== 0) return { saved: false, reason: "commit_failed" };
  }
  const head = await run(["rev-parse", "HEAD"]);
  if (head.code !== 0) return { saved: false, reason: "status_failed" };
  if (head.stdout.trim() === startSha)
    return { saved: false, reason: "nothing_to_save" };
  const pushed = await run(["push", "--quiet"]);
  if (pushed.code !== 0) return { saved: false, reason: "push_failed" };
  return { saved: true, committed: uncommitted };
}

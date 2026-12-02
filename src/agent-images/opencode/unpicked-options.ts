// The option folders Didi did not pick, removed by plain code before the wrapper opens or updates
// a Designer run's pull request (D-515). The merge requires them gone (D-258, D-259), and the
// Designer's instructions say to delete them, but a model can skip that or restore them: in the
// form-trial warm-up (2026-12-02) the Designer restored them twice from an older acceptance
// criterion, and the item escalated each time. So the wrapper keeps the pull request in the shape
// the merge needs, whatever the model did.
//
// What runs, in the work folder, after OpenCode ends with success and its report is not the
// stopped form (./finish.ts), before the files are formatted (./format-changes.ts):
// 1. Only a Designer task whose `approvedOptionFolder` names the approved option's folder, from
//    the runner's own record of Didi's approval (src/core/visual-comparison.ts), is acted on. The
//    runner sends it once Didi approved an option; before that there is nothing to remove.
// 2. The folder must look like `design/<area>/.../options/<name>`, with no `.` or `..` segment
//    (../../core/option-folders.ts); anything else removes nothing (`no_approved_option`).
// 3. The tracked folders beside it at the branch's head: `git ls-tree -d --name-only` of its
//    `options/` folder. When the approved folder is not among them, nothing is removed
//    (`approved_folder_missing`), so a wrong path can never remove every option.
// 4. Every other folder there is removed with `git rm -r`, committed once with the run's own git
//    identity (set at checkout) and the fixed message below, and pushed. A project's husky hook
//    does not run for this commit (`HUSKY=0`).
//
// Every step runs with fixed arguments and no shell. Nothing here fails the run: a step that cannot
// run is reported by name, and the merge's own guard still refuses a pull request that keeps an
// unpicked option. Output is never printed or kept.
import { isOptionFolder } from "../../core/option-folders.ts";
import { passedThrough } from "../shared/environment.ts";
import { execGit, type GitRunner } from "./repo-checkout.ts";

/** The commit's message, fixed. */
export const REMOVE_COMMIT_MESSAGE = "Remove the options Didi did not pick";

export type RemoveOutcome =
  | { removed: true; folders: string[] }
  | {
      removed: false;
      reason:
        | "no_approved_option"
        | "approved_folder_missing"
        | "none_to_remove"
        | "remove_failed"
        | "commit_failed"
        | "push_failed";
    };

export interface RemoveOptions {
  workDir: string;
  /** The approved option's folder, from the task (`approvedOptionFolder`). */
  approvedFolder: string | undefined;
  /** The pod's environment: PATH, the proxy variables and GITHUB_TOKEN are passed on. */
  env: NodeJS.ProcessEnv;
  git?: GitRunner;
}

/** Removes the option folders beside the approved one and pushes that, or says why not. */
export async function removeUnpickedOptions(
  options: RemoveOptions,
): Promise<RemoveOutcome> {
  const { workDir, approvedFolder } = options;
  const git = options.git ?? execGit;
  if (approvedFolder === undefined || !isOptionFolder(approvedFolder)) {
    return { removed: false, reason: "no_approved_option" };
  }
  const env: NodeJS.ProcessEnv = {
    ...passedThrough(options.env),
    HOME: workDir,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    HUSKY: "0",
  };
  const optionsFolder = approvedFolder.slice(0, approvedFolder.lastIndexOf("/"));
  const listed = await git(
    ["ls-tree", "-d", "--name-only", "-z", "HEAD", "--", `${optionsFolder}/`],
    { cwd: workDir, env },
  );
  const folders =
    listed.code === 0 ? listed.stdout.split("\0").filter((f) => f !== "") : [];
  if (!folders.includes(approvedFolder)) {
    return { removed: false, reason: "approved_folder_missing" };
  }
  const others = folders.filter((f) => f !== approvedFolder);
  if (others.length === 0) return { removed: false, reason: "none_to_remove" };

  const removed = await git(["rm", "-r", "-q", "--", ...others], { cwd: workDir, env });
  if (removed.code !== 0) return { removed: false, reason: "remove_failed" };
  const committed = await git(["commit", "--quiet", "-m", REMOVE_COMMIT_MESSAGE], {
    cwd: workDir,
    env,
  });
  if (committed.code !== 0) return { removed: false, reason: "commit_failed" };
  const pushed = await git(["push", "--quiet"], { cwd: workDir, env });
  if (pushed.code !== 0) return { removed: false, reason: "push_failed" };
  return { removed: true, folders: others };
}

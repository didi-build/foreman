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
// 3. The approved folder must be tracked at the commit the run started from: the branch's head at
//    checkout, before OpenCode ran (`startSha`, read by ./image.ts), listed with
//    `git ls-tree -d --name-only` of its `options/` folder. When the start commit is not a full
//    commit id or cannot be read, nothing is removed (`start_commit_missing`). When the approved
//    folder is not among the folders there, it still counts when a commit in the history up to
//    the start touched it (`git rev-list -1 <start> -- <folder>/`): an earlier run, such as a
//    Finishing run that was stopped and saved, may have moved it already (D-548). When neither
//    holds, nothing is removed (`approved_folder_missing`), so a wrong path, or a folder of that
//    name the run made, can never remove every option (D-547).
// 4. The tracked folders beside it at the branch's head, listed the same way (`remove_failed`
//    when git cannot read the head). Every one but the approved folder is removed with
//    `git rm -r`, committed once with the run's own git identity (set at checkout) and the fixed
//    message below, and pushed. A project's husky hook does not run for this commit (`HUSKY=0`).
//    The approved folder is kept when it is still at the head; a run that moved it away (ADR
//    0120's Finishing design moves its screens to `screens/<feature>/`) still has the others
//    removed, and the removal never brings it back. On the spec and build steps the approved
//    folder stays in place, so it is at both the start and the head (D-547).
//
// Every step runs with fixed arguments and no shell. Nothing here fails the run: a step that cannot
// run is reported by name, and the merge's own guard still refuses a pull request that keeps an
// unpicked option. Output is never printed or kept.
import { isOptionFolder } from "../../core/option-folders.ts";
import { passedThrough } from "../shared/environment.ts";
import { execGit, type GitRunner } from "./repo-checkout.ts";

/** The commit's message, fixed. */
export const REMOVE_COMMIT_MESSAGE = "Remove the options Didi did not pick";

/** A full commit id, as git prints it. */
const FULL_SHA = /^[0-9a-f]{40}$/;

export type RemoveOutcome =
  | { removed: true; folders: string[] }
  | {
      removed: false;
      reason:
        | "no_approved_option"
        | "start_commit_missing"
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
  /** The branch's head when the run started, before OpenCode ran; null when git could not say. */
  startSha: string | null;
  /** The pod's environment: PATH, the proxy variables and GITHUB_TOKEN are passed on. */
  env: NodeJS.ProcessEnv;
  git?: GitRunner;
}

/** Removes the option folders beside the approved one and pushes that, or says why not. */
export async function removeUnpickedOptions(
  options: RemoveOptions,
): Promise<RemoveOutcome> {
  const { workDir, approvedFolder, startSha } = options;
  const git = options.git ?? execGit;
  if (approvedFolder === undefined || !isOptionFolder(approvedFolder)) {
    return { removed: false, reason: "no_approved_option" };
  }
  if (startSha === null || !FULL_SHA.test(startSha)) {
    return { removed: false, reason: "start_commit_missing" };
  }
  const env: NodeJS.ProcessEnv = {
    ...passedThrough(options.env),
    HOME: workDir,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    HUSKY: "0",
  };
  const optionsFolder = approvedFolder.slice(0, approvedFolder.lastIndexOf("/"));
  /** The tracked folders in the options folder at `commit`, or null when git cannot read it. */
  const foldersAt = async (commit: string): Promise<string[] | null> => {
    const listed = await git(
      ["ls-tree", "-d", "--name-only", "-z", commit, "--", `${optionsFolder}/`],
      { cwd: workDir, env },
    );
    return listed.code === 0 ? listed.stdout.split("\0").filter((f) => f !== "") : null;
  };

  const atStart = await foldersAt(startSha);
  if (atStart === null) return { removed: false, reason: "start_commit_missing" };
  if (!atStart.includes(approvedFolder)) {
    // Not there at the start: an earlier run may have moved it, so a commit in the history up to
    // the start that touched it counts too (D-548). The run's own commits come after the start.
    const touched = await git(
      ["rev-list", "-1", startSha, "--", `${approvedFolder}/`],
      {
        cwd: workDir,
        env,
      },
    );
    if (touched.code !== 0) return { removed: false, reason: "remove_failed" };
    if (touched.stdout.trim() === "") {
      return { removed: false, reason: "approved_folder_missing" };
    }
  }
  const atHead = await foldersAt("HEAD");
  if (atHead === null) return { removed: false, reason: "remove_failed" };
  const others = atHead.filter((f) => f !== approvedFolder);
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

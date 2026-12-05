// The approved option's folder, put back exactly as Didi approved it, by plain code, before the
// wrapper opens or updates a Designer run's pull request (D-523). The folder stays in the
// repository as the reference (D-253), and the visual comparison renders it at the head and
// refuses to run when its git tree differs from the one at the commit Didi's approval captured
// (D-281, src/core/visual-comparison.ts). The Designer's instructions say to leave it as it was,
// but a model can still edit it: on form-trial (2026-12-05) the Designer added a notes file to the
// approved folder after Didi's pick, so the comparison could not run. So the wrapper keeps the
// folder as Didi approved it, whatever the model did.
//
// What runs, in the work folder, after the unpicked options are removed (./unpicked-options.ts,
// D-515) and the changed files formatted (./format-changes.ts, D-507), last before the pull
// request, so neither can change the folder after it:
// 1. Only a Designer task whose `approvedOptionFolder` and `approvedOptionCommit` name the
//    approved option's folder and the commit its approval captured, both from the runner's own
//    record (src/core/visual-comparison.ts), is acted on. The folder must look like
//    `design/<area>/.../options/<name>` with no `.` or `..` segment (../../core/option-folders.ts)
//    and the commit must be a full commit id; anything else changes nothing
//    (`no_approved_option`).
// 2. The capture commit, fetched from origin by its id when the branch's shallow history does not
//    hold it (`approved_commit_missing` when it cannot be had), and the folder's tree at that
//    commit (`approved_folder_missing` when it is not there).
// 3. When the folder at the branch's head has that same tree, nothing changes (`unchanged`).
// 4. Otherwise the folder as it is at the head is removed with `git rm -r -f` (only that folder,
//    and only when it is there), the approved one checked out from the capture commit, and the
//    index's tree for the folder checked against the approved tree before anything is committed
//    (`restore_failed`). Then one commit with the run's own git identity (set at checkout) and the
//    fixed message below, and a push. A project's husky hook does not run for it (`HUSKY=0`).
//
// Every step runs with fixed arguments and no shell. Nothing here fails the run: a step that
// cannot run is reported by name, and the visual comparison still refuses a changed folder.
// Output is never printed or kept.
import { isOptionFolder } from "../../core/option-folders.ts";
import { passedThrough } from "../shared/environment.ts";
import { execGit, type GitRunner } from "./repo-checkout.ts";

/** The commit's message, fixed. */
export const RESTORE_COMMIT_MESSAGE =
  "Put the approved option back as Didi approved it";

/** A full commit or tree id, as git prints it. */
const OBJECT_ID = /^[0-9a-f]{40}$/;

export type RestoreOutcome =
  | { restored: true }
  | {
      restored: false;
      reason:
        | "no_approved_option"
        | "approved_commit_missing"
        | "approved_folder_missing"
        | "unchanged"
        | "restore_failed"
        | "commit_failed"
        | "push_failed";
    };

export interface RestoreOptions {
  workDir: string;
  /** The approved option's folder, from the task (`approvedOptionFolder`). */
  approvedFolder: string | undefined;
  /** The commit Didi's approval captured the option at, from the task (`approvedOptionCommit`). */
  approvedCommit: string | undefined;
  /** The pod's environment: PATH, the proxy variables and GITHUB_TOKEN are passed on. */
  env: NodeJS.ProcessEnv;
  git?: GitRunner;
}

/** Puts the approved option's folder back as it was at its capture commit and pushes that. */
export async function restoreApprovedOption(
  options: RestoreOptions,
): Promise<RestoreOutcome> {
  const { workDir, approvedFolder, approvedCommit } = options;
  const git = options.git ?? execGit;
  if (
    approvedFolder === undefined ||
    !isOptionFolder(approvedFolder) ||
    approvedCommit === undefined ||
    !OBJECT_ID.test(approvedCommit)
  ) {
    return { restored: false, reason: "no_approved_option" };
  }
  const env: NodeJS.ProcessEnv = {
    ...passedThrough(options.env),
    HOME: workDir,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    HUSKY: "0",
  };
  const run = (args: string[]) => git(args, { cwd: workDir, env });
  /** The tree id of `path` at `commit`, or null when it is not there. */
  const treeAt = async (commit: string): Promise<string | null> => {
    const read = await run([
      "rev-parse",
      "--verify",
      "--quiet",
      `${commit}:${approvedFolder}`,
    ]);
    const id = read.stdout.trim();
    return read.code === 0 && OBJECT_ID.test(id) ? id : null;
  };

  // The checkout holds the branch's last 50 commits; the capture commit can be older.
  if ((await run(["cat-file", "-e", `${approvedCommit}^{commit}`])).code !== 0) {
    const fetched = await run([
      "fetch",
      "--quiet",
      "--no-tags",
      "--depth=1",
      "origin",
      approvedCommit,
    ]);
    if (fetched.code !== 0)
      return { restored: false, reason: "approved_commit_missing" };
  }
  const approvedTree = await treeAt(approvedCommit);
  if (approvedTree === null)
    return { restored: false, reason: "approved_folder_missing" };
  const headTree = await treeAt("HEAD");
  if (headTree === approvedTree) return { restored: false, reason: "unchanged" };

  // The folder as it is goes, and the approved one comes back: an added file is gone, a changed
  // one is as approved and a removed one returns.
  if (headTree !== null) {
    const removed = await run(["rm", "-r", "-q", "-f", "--", approvedFolder]);
    if (removed.code !== 0) return { restored: false, reason: "restore_failed" };
  }
  const restored = await run(["checkout", approvedCommit, "--", approvedFolder]);
  if (restored.code !== 0) return { restored: false, reason: "restore_failed" };
  const written = await run(["write-tree", `--prefix=${approvedFolder}/`]);
  if (written.code !== 0 || written.stdout.trim() !== approvedTree) {
    return { restored: false, reason: "restore_failed" };
  }
  const committed = await run(["commit", "--quiet", "-m", RESTORE_COMMIT_MESSAGE]);
  if (committed.code !== 0) return { restored: false, reason: "commit_failed" };
  const pushed = await run(["push", "--quiet"]);
  if (pushed.code !== 0) return { restored: false, reason: "push_failed" };
  return { restored: true };
}

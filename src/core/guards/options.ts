// The design track's merge check for exploration options (D-258, widened by ADR 0120, D-550). A
// design item keeps one branch and one PR. In Finishing design the Designer moves what it keeps
// of the approved option into the project's permanent folders, and the runner removes the
// options Didi did not pick (D-515). This guard checks it on the move into In QA review, so the
// capture head Didi approved cannot pass before the Designer finishes (O-184), and again before
// the runner merges: the PR at the head carries no option folder at all, the approved option's
// included. It reads the files the PR changes from the head `ci_run`'s `changedPaths`, as
// `privileged_paths_approved` does. It needs no approval: any folder under `design/**/options/`
// in the PR refuses both moves.
import type { GuardCheck, GuardContext } from "../contracts.ts";
import type { Evidence } from "../store.ts";
import { NO_HEAD, headCommit, readCiRun, result } from "./evidence.ts";

/** The guard's name in the registry and the contracts. */
export const OPTION_FOLDERS_GUARD = "option_folders_removed";
const NAME = OPTION_FOLDERS_GUARD;

/** At most this many folders are named in the detail; the rest are counted. */
export const MAX_NAMED_FOLDERS = 20;

/**
 * The option folder a changed path lies in, `design/<area>/<feature>/options/<name>` (D-243), or
 * null when it is in none. Any folder named `options` under `design/` with at least one folder
 * before it counts, whatever the option's name, so a folder with an unexpected name is not missed.
 */
export function optionFolderOf(path: string): string | null {
  const match = /^(design\/(?:[^/]+\/)+?options\/[^/]+)(?:\/|$)/.exec(path);
  return match ? (match[1] as string) : null;
}

/** The option folders in the PR at a head, sorted, or why they cannot be read (fails closed). */
export type OptionFolders = { problem: string } | { folders: string[] };

/**
 * The option folders among a `ci_run`'s `changedPaths`, sorted. A problem when the payload is
 * malformed or the changed paths are not recorded. Reads nothing else.
 */
export function optionFoldersIn(ciRun: Evidence): OptionFolders {
  const ci = readCiRun(ciRun.payload);
  if (!ci) return { problem: "malformed ci_run payload" };
  if (!ci.changedPaths) {
    return {
      problem:
        "the PR's changed paths are not recorded, so its option folders cannot be checked",
    };
  }
  const folders = [
    ...new Set(
      ci.changedPaths.map(optionFolderOf).filter((f): f is string => f !== null),
    ),
  ].sort();
  return { folders };
}

/** The folders named in a detail: at most `MAX_NAMED_FOLDERS`, the rest counted. */
export function namedFolders(folders: string[]): string {
  const named = folders.slice(0, MAX_NAMED_FOLDERS).join(", ");
  const more =
    folders.length > MAX_NAMED_FOLDERS
      ? ` and ${folders.length - MAX_NAMED_FOLDERS} more`
      : "";
  return `${named}${more}`;
}

/**
 * The PR at the head carries no exploration option folder: no path among the head `ci_run`'s
 * `changedPaths` lies under `design/**\/options/`. It fails closed when the changed paths are not
 * recorded. The detail names the folders, never an id.
 */
export async function optionFoldersRemoved(ctx: GuardContext): Promise<GuardCheck> {
  const head = await headCommit(ctx);
  if (!head) return result(NAME, false, [], NO_HEAD);
  const ids = [head.ciRun.id];
  const found = optionFoldersIn(head.ciRun);
  if ("problem" in found) return result(NAME, false, ids, found.problem);
  if (found.folders.length === 0) {
    return result(NAME, true, ids, `no option folder in the PR on head ${head.sha}`);
  }
  return result(
    NAME,
    false,
    ids,
    `option folders are still in the PR on head ${head.sha}: ${namedFolders(found.folders)}`,
  );
}

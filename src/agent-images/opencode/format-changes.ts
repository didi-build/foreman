// The run's changed files, formatted with the project's own Prettier before the wrapper opens the
// run's pull request (D-507). Plain code, not the model: the Developer's and Designer's
// instructions say to run the checks, but a model can skip that, and form-trial's Designer pushed
// unformatted files round after round, so CI's format check stayed red (2026-12-01). The check is
// the project's own `prettier --check .`, so formatting the files the run changed, with the same
// Prettier, removes that failure whatever the model remembers.
//
// What runs, in the work folder, after OpenCode ends with success and its report is not the
// stopped form (./finish.ts):
// 1. Only a project whose package.json lists `prettier` (dependencies or devDependencies) is
//    formatted; any other is left as it is (`no_formatter`).
// 2. The files the run changed: `git diff --name-only --diff-filter=ACMR <start> HEAD`, from the
//    branch's head when the run started (`startSha`) to its head now. Files from earlier runs are
//    not touched; deleted files are not formatted.
// 3. The project's Prettier from node_modules, or, when it is not installed, after
//    `npm ci --ignore-scripts --no-audit --no-fund`: the lockfile's exact versions, with no
//    install script run, through the run's egress proxy to the project's registry (D-187), with
//    npm's cache in the temporary folder, never in the project.
// 4. `prettier --write --ignore-unknown -- <files>`: the project's own config and .prettierignore
//    decide (so an approved option page is never reformatted), and a file Prettier does not know
//    is skipped.
// 5. When that changed anything, one commit with the run's own git identity (set at checkout),
//    `git add` of those files only, and `git push` with the run's credential helper. A project's
//    husky hook does not run for this commit (`HUSKY=0`): the project's CI runs its whole check on
//    the pushed head.
//
// Every step runs with fixed arguments and no shell, bounded in time. Nothing here fails the run:
// a step that cannot run is reported by name and the wrapper goes on to the pull request, so the
// project's CI still catches what was not formatted. Output is never printed or kept.
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { passedThrough } from "../shared/environment.ts";
import { npmCacheDir } from "./command.ts";
import { execGit, type GitRunner } from "./repo-checkout.ts";

/** The commit's message, fixed. */
export const FORMAT_COMMIT_MESSAGE =
  "Format the run's changed files with the project's Prettier";

const FULL_SHA = /^[0-9a-f]{40}$/;
/** npm's install and Prettier's run, each. */
const STEP_TIMEOUT_MS = 300_000;
/** The most files one run formats; a larger change is left to CI. */
export const MAX_FORMATTED_FILES = 500;

export type FormatOutcome =
  | { formatted: true; files: number }
  | {
      formatted: false;
      reason:
        | "no_formatter"
        | "no_changes"
        | "too_many_files"
        | "install_failed"
        | "format_failed"
        | "already_formatted"
        | "commit_failed"
        | "push_failed";
    };

/** A command with fixed arguments in `cwd`, never through a shell; its exit code. */
export type CommandRunner = (
  file: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => Promise<number>;

/** The real runner: bounded, output discarded. */
export const execCommand: CommandRunner = (file, args, { cwd, env }) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { cwd, env, timeout: STEP_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
      (error) => {
        resolve(error === null ? 0 : typeof error.code === "number" ? error.code : 1);
      },
    );
  });

export interface FormatOptions {
  workDir: string;
  /** The branch's head when the run started. */
  startSha: string;
  /** The pod's environment: PATH, the proxy variables and GITHUB_TOKEN are passed on. */
  env: NodeJS.ProcessEnv;
  /** Where npm keeps its cache, outside the project. */
  tmpDir: string;
  git?: GitRunner;
  run?: CommandRunner;
}

/** Whether the project's package.json lists Prettier. A file it cannot read lists nothing. */
function listsPrettier(workDir: string): boolean {
  try {
    const pkg = JSON.parse(
      readFileSync(join(workDir, "package.json"), "utf8"),
    ) as Record<string, unknown>;
    return ["dependencies", "devDependencies"].some((key) => {
      const deps = pkg[key];
      return typeof deps === "object" && deps !== null && "prettier" in deps;
    });
  } catch {
    return false;
  }
}

/** Formats the files the run changed and pushes the result, or says why not. */
export async function formatChangedFiles(
  options: FormatOptions,
): Promise<FormatOutcome> {
  const { workDir, startSha, tmpDir } = options;
  const git = options.git ?? execGit;
  const run = options.run ?? execCommand;
  const env: NodeJS.ProcessEnv = {
    ...passedThrough(options.env),
    HOME: workDir,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    npm_config_cache: npmCacheDir(tmpDir),
    // A project's husky hooks run its whole check on every commit; CI runs that check on the
    // pushed head, so the format commit does not run it again (husky reads HUSKY=0).
    HUSKY: "0",
  };
  if (!FULL_SHA.test(startSha) || !listsPrettier(workDir)) {
    return { formatted: false, reason: "no_formatter" };
  }
  const diff = await git(
    ["diff", "--name-only", "--diff-filter=ACMR", "-z", startSha, "HEAD"],
    { cwd: workDir, env },
  );
  if (diff.code !== 0) return { formatted: false, reason: "no_changes" };
  const files = diff.stdout.split("\0").filter((f) => f !== "");
  if (files.length === 0) return { formatted: false, reason: "no_changes" };
  if (files.length > MAX_FORMATTED_FILES) {
    return { formatted: false, reason: "too_many_files" };
  }

  const prettier = join(workDir, "node_modules", ".bin", "prettier");
  if (!existsSync(prettier)) {
    const installed = await run(
      "npm",
      ["ci", "--ignore-scripts", "--no-audit", "--no-fund"],
      { cwd: workDir, env },
    );
    if (installed !== 0 || !existsSync(prettier)) {
      return { formatted: false, reason: "install_failed" };
    }
  }
  const wrote = await run(prettier, ["--write", "--ignore-unknown", "--", ...files], {
    cwd: workDir,
    env,
  });
  if (wrote !== 0) return { formatted: false, reason: "format_failed" };

  const status = await git(["status", "--porcelain", "-z", "--", ...files], {
    cwd: workDir,
    env,
  });
  if (status.code !== 0 || status.stdout === "") {
    return { formatted: false, reason: "already_formatted" };
  }
  const added = await git(["add", "--", ...files], { cwd: workDir, env });
  const committed =
    added.code === 0
      ? await git(["commit", "--quiet", "-m", FORMAT_COMMIT_MESSAGE], {
          cwd: workDir,
          env,
        })
      : added;
  if (committed.code !== 0) return { formatted: false, reason: "commit_failed" };
  const pushed = await git(["push", "--quiet"], { cwd: workDir, env });
  if (pushed.code !== 0) return { formatted: false, reason: "push_failed" };
  return { formatted: true, files: files.length };
}

/** The branch's head now, or null when git cannot say. */
export async function headSha(
  workDir: string,
  env: NodeJS.ProcessEnv,
  git: GitRunner = execGit,
): Promise<string | null> {
  const head = await git(["rev-parse", "HEAD"], {
    cwd: workDir,
    env: { ...passedThrough(env), HOME: workDir, GIT_CONFIG_NOSYSTEM: "1" },
  });
  const sha = head.stdout.trim();
  return head.code === 0 && FULL_SHA.test(sha) ? sha : null;
}

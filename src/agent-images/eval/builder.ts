// One building run of the weekly model test (ADR 0141): the Developer, Platform or the Designer works
// on a case's item with the coding runtime, the config, the limits and the instructions a real run
// has (../opencode/session.ts), in a repository on this machine that takes the place of GitHub.
//
// - **The repository.** The case's tree is the one commit of a bare repository in a temporary
//   folder, and the run's work folder is checked out from it as from GitHub, so the model
//   commits and pushes as it always does. Nothing leaves this machine but the model's calls.
// - **What counts** is what the run pushed, as for a pull request. It is checked out afresh, and
//   the repository's own check command and the case's checks run on that. They run code the model
//   wrote, so they get no address and no name of a credential, and a minute each.
// - **The end.** A usable report means built, the stopped form means stopped (../opencode/report.ts).
//   Any other end is the run's own error, as for every job.
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { RunLimits } from "../../core/runs.ts";
import type { ServiceTier } from "../../core/store.ts";
import type { BuildOutcome } from "../../eval/build-scoring.ts";
import { CHECKS_DIR } from "../../eval/build-cases.ts";
import type { BuildRun } from "../../eval/inputs.ts";
import { headSha } from "../opencode/format-changes.ts";
import { checkoutRepository, execGit } from "../opencode/repo-checkout.ts";
import { parseRunReport } from "../opencode/report.ts";
import { runAgentSession } from "../opencode/session.ts";
import type { RunPrice } from "../shared/price.ts";
import type { AgentResult } from "../shared/result.ts";
import { PLACEHOLDER_CREDENTIAL, type ModelApi } from "../shared/settings.ts";
import { startStandIns } from "./stand-ins.ts";

/** Where the coding runtime is, as its image has it (../opencode/Dockerfile). */
export interface BuildTools {
  cliPath: string;
  configHome: string;
}

export interface BuildOptions {
  run: BuildRun;
  /** The case's folder, for its checks. */
  caseDir: string;
  repository: string;
  /** The run's own id, which is also its cache key at the provider. */
  runId: string;
  model: string;
  modelApi: ModelApi;
  modelBaseUrl: string;
  tier: ServiceTier;
  price: RunPrice;
  limits: RunLimits;
  maxOutputTokens: number;
  tools: BuildTools;
  /** The job's environment: only PATH, the folders and the proxy's names are passed on. */
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
}

export interface BuildEnd {
  result: AgentResult;
  /** Null when the run ended without an answer. */
  outcome: BuildOutcome | null;
}

const DEFAULT_BRANCH = "main";
const CHECK_TIMEOUT_MS = 60_000;
const CHECK_OUTPUT_BYTES = 16 * 1024 * 1024;

/** Runs a command to its end. Its output is never kept. */
const passes = (
  file: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<boolean> =>
  new Promise((done) => {
    execFile(
      file,
      args,
      { ...options, timeout: CHECK_TIMEOUT_MS, maxBuffer: CHECK_OUTPUT_BYTES },
      (error) => done(error === null),
    );
  });

/** Writes files into a folder. */
export function writeFiles(dir: string, files: ReadonlyMap<string, string>): void {
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/** Whether a folder of work passes its own check command, and whether it passes the case's checks. */
export async function checkWork(
  workDir: string,
  caseDir: string,
  { homeDir, path }: { homeDir: string; path: string },
): Promise<{ projectPasses: boolean; casePasses: boolean }> {
  const checksDir = resolve(caseDir, CHECKS_DIR);
  // A case that should have stopped has none, and nothing built there is right.
  const checks = existsSync(checksDir)
    ? readdirSync(checksDir).filter((name) => name.endsWith(".test.ts"))
    : [];
  const env = { PATH: path, HOME: homeDir, FOREMAN_WORK: resolve(workDir) };
  return {
    projectPasses: await passes("npm", ["run", "check"], { cwd: workDir, env }),
    casePasses:
      checks.length > 0 &&
      (await passes(
        process.execPath,
        ["--test", ...checks.map((name) => join(checksDir, name))],
        { cwd: homeDir, env },
      )),
  };
}

/** Git for the job's own steps, with a name of its own and no setting of the machine's. */
function gitIn(homeDir: string, path: string) {
  const env = {
    PATH: path,
    HOME: homeDir,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
  return async (cwd: string, ...args: string[]): Promise<string> => {
    const { code, stdout } = await execGit(
      ["-c", "user.name=Foreman", "-c", "user.email=eval@foreman.invalid", ...args],
      { cwd, env },
    );
    if (code !== 0) throw new Error(`the case's repository: git ${args[0]} failed`);
    return stdout;
  };
}

/** What a run that ended with a message did: its report, what it pushed and the checks on that. */
async function outcomeOf(
  finalText: string,
  places: {
    branch: string;
    originDir: string;
    caseDir: string;
    root: string;
    homeDir: string;
    path: string;
  },
): Promise<BuildOutcome> {
  const report = parseRunReport(finalText);
  if ("problem" in report) return { ended: "no_report" };
  if ("stopped" in report) return { ended: "stopped" };

  const { branch, originDir, caseDir, root, homeDir, path } = places;
  const git = gitIn(homeDir, path);
  const pushed = await git(originDir, "for-each-ref", `refs/heads/${branch}`);
  if (pushed.trim() === "")
    return { ended: "built", changed: [], projectPasses: false, casePasses: false };
  const names = await git(
    originDir,
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    DEFAULT_BRANCH,
    branch,
  );
  const pushedDir = join(root, "pushed");
  await git(root, "clone", "--quiet", "--branch", branch, originDir, pushedDir);
  return {
    ended: "built",
    changed: names.split("\0").filter((file) => file !== ""),
    ...(await checkWork(pushedDir, caseDir, { homeDir, path })),
  };
}

export async function runBuild(options: BuildOptions): Promise<BuildEnd> {
  const { run, env, limits } = options;
  const task = run.task;
  const branch = task.branch as string;
  const role = run.role === "designer" ? "designer" : "developer";
  const path = env.PATH ?? "";
  const root = mkdtempSync(join(env.TMPDIR ?? "/tmp", "foreman-eval-"));
  const folder = (name: string): string => {
    const dir = join(root, name);
    mkdirSync(dir);
    return dir;
  };
  const [homeDir, seedDir, originDir, workDir, tmpDir] = [
    "home",
    "seed",
    "origin",
    "work",
    "tmp",
  ].map(folder) as [string, string, string, string, string];
  const git = gitIn(homeDir, path);
  const standIns = await startStandIns();
  try {
    writeFiles(seedDir, run.files);
    await git(
      originDir,
      "init",
      "--quiet",
      "--bare",
      `--initial-branch=${DEFAULT_BRANCH}`,
    );
    await git(seedDir, "init", "--quiet", `--initial-branch=${DEFAULT_BRANCH}`);
    await git(seedDir, "add", "--all", "--force");
    await git(seedDir, "commit", "--quiet", "--message", "The project so far");
    await git(seedDir, "push", "--quiet", originDir, DEFAULT_BRANCH);

    const runEnv: NodeJS.ProcessEnv = {
      ...env,
      TMPDIR: tmpDir,
      GITHUB_TOKEN: PLACEHOLDER_CREDENTIAL,
      FOREMAN_RUN_ID: options.runId,
      FOREMAN_ROLE: role,
      FOREMAN_REPOSITORY: options.repository,
      FOREMAN_STATE_API_URL: standIns.stateApiUrl,
      FOREMAN_STATE_API_TOKEN: PLACEHOLDER_CREDENTIAL,
      FOREMAN_LOOKUP_URL: standIns.lookupUrl,
    };
    await checkoutRepository({
      workDir,
      repository: options.repository,
      branch,
      role,
      env: runEnv,
      remoteUrl: originDir,
    });
    const { result } = await runAgentSession(
      {
        settings: {
          runId: options.runId,
          role,
          model: options.model,
          maxTurns: limits.maxTurns,
          maxUsd: limits.maxUsd,
          modelApi: options.modelApi,
          modelBaseUrl: options.modelBaseUrl,
          serviceTier: options.tier,
          price: options.price,
          maxOutputTokens: options.maxOutputTokens,
          magicPathUrl: undefined,
          workDir,
          ...options.tools,
        },
        task,
        branch,
        startSha: await headSha(workDir, runEnv),
        tmpDir,
        env: runEnv,
      },
      { signal: options.signal },
    );
    if (result.status !== "success") return { result, outcome: null };
    try {
      const outcome = await outcomeOf(result.finalText, {
        branch,
        originDir,
        caseDir: options.caseDir,
        root,
        homeDir,
        path,
      });
      return { result, outcome };
    } catch {
      // The run is still paid for, so the week's spend counts it.
      const failed = "what the run pushed could not be checked";
      return {
        result: { ...result, status: "error", finalText: "", errorText: failed },
        outcome: null,
      };
    }
  } finally {
    await standIns.close();
    rmSync(root, { recursive: true, force: true });
  }
}

// The project's packages, installed by plain code before the model starts (D-676). The checkout has
// no node_modules, and the instructions tell the model to run the project's check, so that check
// failed on a missing package before it looked at the work. Some runs then stopped to ask for a
// decision, and some gave up on the check. Installing is the same step for every project, so it
// costs no model turn.
//
// `npm ci --ignore-scripts` in the work folder, as the format step installs (./format-changes.ts):
// the lockfile's exact versions, no install script run, through the run's egress proxy to the
// project's registry (D-187), and with no credential in its environment. Only a project with a
// package-lock.json at its root is installed. It never fails the run: the instructions say what to
// do when a package is missing. npm's cache is removed afterwards, since the run's disk is small.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { npmCacheDir } from "./command.ts";
import { execCommand, type CommandRunner } from "./format-changes.ts";

export type InstallOutcome =
  { installed: true } | { installed: false; reason: "no_lockfile" | "install_failed" };

export interface InstallOptions {
  workDir: string;
  /** The pod's environment: only PATH and the proxy variables are passed on. */
  env: NodeJS.ProcessEnv;
  tmpDir: string;
  run?: CommandRunner;
}

const PASSED_ON = [
  "PATH",
  "LANG",
  "HTTPS_PROXY",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
];

export async function installPackages(
  options: InstallOptions,
): Promise<InstallOutcome> {
  const { workDir, tmpDir } = options;
  if (!existsSync(join(workDir, "package-lock.json"))) {
    return { installed: false, reason: "no_lockfile" };
  }
  const env: NodeJS.ProcessEnv = {
    HOME: workDir,
    TMPDIR: tmpDir,
    npm_config_cache: npmCacheDir(tmpDir),
  };
  for (const name of PASSED_ON) {
    if (options.env[name] !== undefined) env[name] = options.env[name];
  }
  const code = await (options.run ?? execCommand)(
    "npm",
    ["ci", "--ignore-scripts", "--no-audit", "--no-fund"],
    { cwd: workDir, env },
  );
  rmSync(npmCacheDir(tmpDir), { recursive: true, force: true });
  return code === 0
    ? { installed: true }
    : { installed: false, reason: "install_failed" };
}

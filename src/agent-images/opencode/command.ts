// The exact OpenCode command for a Developer or Designer run (docs/spikes/opencode-runtime.md,
// "What the image needs", D-172). Pure: the same settings give the same command. The binary is
// called by its path with an argument list, never through a shell. The prompt goes in on stdin,
// not as an argument: OpenCode quotes a message argument before sending it, and stdin arrives
// byte for byte with no size limit.
//
// A Designer run's report turn (D-538, ./report-turn.ts) is the same command with
// `--session <id>`, which continues the main run's session, and no `--title`. Checked against
// OpenCode 1.19.5 with a fake provider: the continued run sends the whole earlier conversation,
// its events carry the same session id, and it makes no title request: `--session` reuses the
// session as it is, `--title` is read only when a session is created, and OpenCode asks the
// model for a title only for a session's first message.
import { join } from "node:path";

import { passedThrough } from "../shared/environment.ts";
import { PROVIDER_ID } from "./config.ts";
import type { OpenCodeSettings } from "./settings.ts";

export interface OpenCodeCommand {
  /** The pinned binary's absolute path. */
  file: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
}

/**
 * OpenCode's switches: no model list fetch, no update check, no language server downloads, no
 * project or Claude Code config, no default plugins and no external skills. Telemetry stays off
 * because no OTEL_* or OPENCODE_ENABLE_* variable is ever passed.
 */
export const OPENCODE_SWITCHES: Readonly<Record<string, string>> = {
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
  OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  OPENCODE_DISABLE_CLAUDE_CODE: "1",
  OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
  OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
};

/**
 * How long OpenCode lets one shell command run when the model names no time (D-676). Its own
 * default is 2 minutes, and a project's whole check takes longer than that in a run's pod, so
 * every run that did as it was told had its check cut off. Well below the run's own deadline.
 */
export const SHELL_COMMAND_TIMEOUT_MS = 15 * 60_000;

/** npm's cache for one run: outside the project, and shared by every step of the run. */
export const npmCacheDir = (tmpDir: string): string =>
  join(tmpDir, "foreman-npm-cache");

export function openCodeCommand(
  settings: Pick<
    OpenCodeSettings,
    "runId" | "model" | "cliPath" | "configHome" | "workDir"
  >,
  configPath: string,
  tmpDir: string,
  env: NodeJS.ProcessEnv,
  /** The report turn's: the main run's session, continued (D-538). */
  sessionId?: string,
): OpenCodeCommand {
  return {
    file: settings.cliPath,
    args: [
      "run",
      "--format",
      "json",
      // No external plugins. Repository plugins are refused before the start (./checkout.ts).
      "--pure",
      ...(sessionId === undefined
        ? // A title of our own: without it OpenCode first asks the model for one, in a request
          // no event reports, so its tokens would be missing from the cost.
          ["--title", settings.runId]
        : // The session keeps the title it was created with.
          ["--session", sessionId]),
      "-m",
      `${PROVIDER_ID}/${settings.model}`,
    ],
    cwd: settings.workDir,
    env: {
      ...passedThrough(env),
      // The work folder (emptyDir) holds OpenCode's session database, logs and cache.
      HOME: settings.workDir,
      // Bun unpacks its native libraries here at each start.
      TMPDIR: tmpDir,
      // Read-only, with `opencode/.gitignore` already there, so OpenCode installs nothing.
      XDG_CONFIG_HOME: settings.configHome,
      OPENCODE_CONFIG: configPath,
      ...OPENCODE_SWITCHES,
      OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS: String(SHELL_COMMAND_TIMEOUT_MS),
      // A project's husky hook runs its whole check on every commit. The model runs that check
      // itself and CI runs it on the pushed head, as for the wrapper's own commits (D-676).
      HUSKY: "0",
      npm_config_cache: npmCacheDir(tmpDir),
    },
  };
}

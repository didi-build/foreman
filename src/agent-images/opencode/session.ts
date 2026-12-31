// The model's part of a Developer or Designer run (D-222, D-223), from a work folder that is checked
// out to the run's result: write the per-run config, run the pinned binary once, enforce the
// dollar cap and the turn limit from its events, and for a Designer run save its work (D-526) and
// give it its report turn (D-538). It opens no pull request and talks to no GitHub, so the weekly
// model test runs its building cases through it too (ADR 0141, ../eval/builder.ts).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { AgentResult } from "../shared/result.ts";
import type { AgentTaskFile } from "../shared/task.ts";
import { openCodeCommand } from "./command.ts";
import { capTier, openCodeConfig, reportTurnConfig } from "./config.ts";
import { EMPTY_TALLY, addEventLine, type RunTally } from "./events.ts";
import { limitStop, mainRunLimits, type LimitStop } from "./limits.ts";
import { runOpenCode, SYSTEM_CLOCK, type StopClock } from "./process.ts";
import { runReportTurn, wantsReportTurn } from "./report-turn.ts";
import { openCodeResult } from "./result.ts";
import { saveRunWork, type SaveOptions, type SaveOutcome } from "./save-work.ts";
import type { OpenCodeSettings } from "./settings.ts";

/**
 * How OpenCode starts the context tools' MCP server (ADR 0119 slice 3c): this Node, by its path,
 * and the server's file beside this one, by its path. No shell and no PATH lookup.
 */
const CONTEXT_SERVER = {
  node: process.execPath,
  script: fileURLToPath(new URL("./context-mcp.ts", import.meta.url)),
};

/** The settings the model's part reads. None is a credential. */
export type SessionSettings = Pick<
  OpenCodeSettings,
  | "runId"
  | "role"
  | "model"
  | "maxTurns"
  | "maxUsd"
  | "modelApi"
  | "modelBaseUrl"
  | "serviceTier"
  | "price"
  | "maxOutputTokens"
  | "magicPathUrl"
  | "cliPath"
  | "configHome"
  | "workDir"
>;

export interface SessionInput {
  settings: SessionSettings;
  task: AgentTaskFile;
  /** The run's branch, checked out in the work folder. */
  branch: string;
  /** Where the run starts from. Without it a Designer run's work is not saved. */
  startSha: string | null;
  tmpDir: string;
  env: NodeJS.ProcessEnv;
}

export interface SessionDeps {
  /** The SIGKILL grace timer. Tests pass a fake one. */
  clock?: StopClock;
  /** The time a retry-after date is measured from. */
  now?: () => Date;
  magicPathEnabled?: boolean;
  /** Committing and pushing the work a Designer run left behind (D-526, D-538). */
  saveWork?: (options: SaveOptions) => Promise<SaveOutcome>;
  /** Stops the run when it is given up, as the pod's SIGTERM does. */
  signal?: AbortSignal;
}

export interface SessionEnd {
  result: AgentResult;
  /** Whether the wrapper tried to save the run's work, and what came of it. */
  saveRan: boolean;
  saved: SaveOutcome | null;
}

export async function runAgentSession(
  { settings, task, branch, startSha, tmpDir, env }: SessionInput,
  deps: SessionDeps = {},
): Promise<SessionEnd> {
  // The config and instructions live outside the repository, readable by this user only. The
  // config is built first, so a task it refuses leaves nothing behind.
  const runDir = join(tmpDir, `foreman-opencode-${settings.runId}`);
  const instructionsPath = join(runDir, "instructions.md");
  const configPath = join(runDir, "opencode.json");
  const config = openCodeConfig(
    settings,
    task,
    instructionsPath,
    deps.magicPathEnabled,
    CONTEXT_SERVER,
  );
  mkdirSync(runDir, { mode: 0o700 });
  writeFileSync(instructionsPath, task.instructions, { mode: 0o600 });
  writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
  const command = openCodeCommand(settings, configPath, tmpDir, env);

  const priceTier = capTier(settings.price, settings.serviceTier);
  const now = deps.now ?? (() => new Date());
  const addLine = (current: RunTally, line: string) =>
    addEventLine(current, line, settings.price, priceTier, now());
  // A Designer run's main run keeps its last turn for the report turn (D-538).
  const limits = mainRunLimits(settings);
  let tally: RunTally = EMPTY_TALLY;
  let limit: LimitStop | null = null;
  let end;
  try {
    end = await runOpenCode(
      command,
      task.input,
      (line) => {
        tally = addLine(tally, line);
        limit = limitStop(tally, limits);
        return limit === null ? undefined : "stop";
      },
      deps.clock ?? SYSTEM_CLOCK,
      undefined,
      deps.signal,
    );
  } catch {
    throw new Error("OpenCode could not be started");
  }
  const stoppedFromOutside = end.stopped && limit === null;
  let ran = openCodeResult(
    tally,
    { exitCode: end.exitCode, limit, stoppedFromOutside },
    settings.serviceTier,
  );
  // The Designer's work committed and pushed whatever the end, unless the run was stopped from
  // outside (D-538), before the report turn, which cannot change it, and before every step and
  // the pull request (D-526). A save that throws is "not saved" and never fails the run.
  const saveRan = settings.role === "designer" && !stoppedFromOutside;
  let saved: SaveOutcome | null = null;
  if (saveRan && startSha) {
    saved = await (deps.saveWork ?? saveRunWork)({
      workDir: settings.workDir,
      branch,
      startSha,
      env,
    }).catch(() => null);
  }
  // The run's last turn for its report (D-538); one that cannot be set up leaves the main
  // run's result as it is.
  const main = { result: ran, limit, tally };
  const sessionId = tally.sessionId;
  if (sessionId !== null && wantsReportTurn(settings, main)) {
    const reportConfigPath = join(runDir, "opencode-report.json");
    ran = await Promise.resolve()
      .then(() => {
        writeFileSync(reportConfigPath, JSON.stringify(reportTurnConfig(config)), {
          mode: 0o600,
        });
        return runReportTurn(main, {
          command: openCodeCommand(settings, reportConfigPath, tmpDir, env, sessionId),
          clock: deps.clock ?? SYSTEM_CLOCK,
          addLine,
          requestedTier: settings.serviceTier,
        });
      })
      .catch(() => main.result);
  }
  return { result: ran, saveRan, saved };
}

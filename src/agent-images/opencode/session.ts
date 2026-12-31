// The model's part of a Developer or Designer run (D-222, D-223), from a work folder that is checked
// out to the run's result: write the per-run config, run the pinned binary once, enforce the
// dollar cap and the turn limit from its events, save its work (D-526) and give it its report turn
// (D-538). It opens no pull request and talks to no GitHub, so the weekly model test runs its
// building cases through it too (ADR 0141, ../eval/builder.ts).
//
// Since D-674 a Developer run gets both as well, and a run that reports finished work while its
// branch has nothing new is told so once, in the same session with its tools and within the same
// limits (`NOTHING_CHANGED_PROMPT`). Why: in December 2026, 24 of the Developer's 44 failed runs
// ended with a report but no pull request to open, and 15 with no usable report.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { AgentResult } from "../shared/result.ts";
import type { AgentTaskFile } from "../shared/task.ts";
import { openCodeCommand } from "./command.ts";
import { capTier, openCodeConfig, reportTurnConfig } from "./config.ts";
import { EMPTY_TALLY, addEventLine, type RunTally } from "./events.ts";
import { limitStop, mainRunLimits, reachesCap, type LimitStop } from "./limits.ts";
import { runOpenCode, SYSTEM_CLOCK, type StopClock } from "./process.ts";
import { parseRunReport } from "./report.ts";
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
  /** Where the run starts from. Without it the run's work is not saved. */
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
  /** Committing and pushing the work a run left behind (D-526, D-538, D-674). */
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

/** What a run is told, once, when it reports finished work and its branch has nothing new. */
export const NOTHING_CHANGED_PROMPT =
  "Your report says the work is done, but this run changed no file: the branch is as it was when you started. Make the change now with your tools, then end with your final report again. If there is nothing to change, or something stops you, end with the stopped form your instructions give.";

/** Whether the run reported finished work although it left the branch as it found it. */
const claimsWorkItDidNotDo = (ran: AgentResult, saved: SaveOutcome | null): boolean =>
  ran.status === "success" &&
  saved?.saved === false &&
  saved.reason === "nothing_to_save" &&
  "report" in parseRunReport(ran.finalText);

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
  const priceTier = capTier(settings.price, settings.serviceTier);
  const now = deps.now ?? (() => new Date());
  const addLine = (current: RunTally, line: string) =>
    addEventLine(current, line, settings.price, priceTier, now());
  // The main run keeps its last turn for the report turn (D-538).
  const limits = mainRunLimits(settings);
  let tally: RunTally = EMPTY_TALLY;
  let limit: LimitStop | null = null;
  let stoppedFromOutside = false;
  /** The model works until it ends or reaches a limit; `continued` is the session it goes on in. */
  const work = async (prompt: string, continued?: string): Promise<AgentResult> => {
    const end = await runOpenCode(
      openCodeCommand(settings, configPath, tmpDir, env, continued),
      prompt,
      (line) => {
        tally = addLine(tally, line);
        limit = limitStop(tally, limits);
        return limit === null ? undefined : "stop";
      },
      deps.clock ?? SYSTEM_CLOCK,
      undefined,
      deps.signal,
    );
    stoppedFromOutside = end.stopped && limit === null;
    return openCodeResult(
      tally,
      { exitCode: end.exitCode, limit, stoppedFromOutside },
      settings.serviceTier,
    );
  };
  // The run's work committed and pushed whatever the end, unless the run was stopped from
  // outside (D-538), before the report turn, which cannot change it, and before every step and
  // the pull request (D-526). A save that throws is "not saved" and never fails the run.
  let saveRan = false;
  let saved: SaveOutcome | null = null;
  const save = async (): Promise<void> => {
    saveRan = !stoppedFromOutside;
    if (!saveRan || !startSha) return;
    saved = await (deps.saveWork ?? saveRunWork)({
      workDir: settings.workDir,
      branch,
      startSha,
      env,
    }).catch(() => null);
  };

  let ran: AgentResult;
  try {
    ran = await work(task.input);
  } catch {
    throw new Error("OpenCode could not be started");
  }
  await save();
  const sessionId = tally.sessionId;
  if (
    sessionId !== null &&
    tally.turns < limits.maxTurns &&
    !reachesCap(tally, limits.maxUsd) &&
    claimsWorkItDidNotDo(ran, saved)
  ) {
    const first = ran;
    ran = await work(NOTHING_CHANGED_PROMPT, sessionId).catch(() => first);
    await save();
  }
  // The run's last turn for its report (D-538); one that cannot be set up leaves the main
  // run's result as it is.
  const main = { result: ran, limit, tally };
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

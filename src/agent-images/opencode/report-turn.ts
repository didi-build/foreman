// A run's report turn (D-538 for the Designer, D-674 for the Developer): plain code keeps the run's last turn for its report. The
// main OpenCode run is held to one turn fewer (./limits.ts). When it ends at that limit, or ends
// with a final answer whose report is not usable, the wrapper gives the model one more turn in the
// same OpenCode session, with every tool denied, and the fixed prompt below on stdin. Why: a
// Designer run used all 100 of its turns, and on its last step OpenCode only added its own
// last-step text, which asks for a closing message of its own shape; the model wrote one, the
// final message had no usable report, and the run failed with nothing to show for its turns.
//
// When it runs (`wantsReportTurn`): only on a run of 2 turns or more, and only when the
// main run was stopped at its turn limit, or ended with the model's final answer whose report
// `parseRunReport` refuses. Never after the dollar cap, a provider or OpenCode error, a non-zero
// exit, a stop from outside, the stopped form or a usable report; never when the cap could be
// passed by another request, by the rule the main run's stop uses (`reachesCap`); never without
// the main run's session id, or when the run has no turn left.
//
// The turn (`runReportTurn`): `opencode run --session <id>` with the report turn's config
// (./config.ts `reportTurnConfig`, ./command.ts). Its events add to the main run's tally, so the
// result line counts the whole run, and the wrapper lets one step through: after a step that is
// not the model's final answer it stops OpenCode, and nothing after that step is counted. So the
// run's turns never pass its limit. When that step is the model's final answer (exit 0, no error,
// `stop`), the run's result is a success from the whole tally with the report turn's text as the
// final message, and ./finish.ts reads the report as usual: a usable one opens the pull request,
// the stopped form ends `needs_decision`, anything else is the usual "no usable report" error.
// Otherwise (a tool call, an error, a crash, the pod's SIGTERM, a turn that could not start), the
// run's result is the main run's, with its status and texts, counting the report turn's turns,
// cost and tokens. Nothing here throws.
//
// The prompt is model-facing wording that Didi approves with the pull request that changes it.
import type { ServiceTier } from "../../core/store.ts";
import type { AgentResult } from "../shared/result.ts";
import { servedTier } from "../shared/tiers.ts";
import type { OpenCodeCommand } from "./command.ts";
import { EMPTY_TALLY, type RunTally } from "./events.ts";
import { reachesCap, reservesReportTurn, type LimitStop } from "./limits.ts";
import { runOpenCode, type ChildEnd, type StopClock } from "./process.ts";
import { parseRunReport } from "./report.ts";
import { openCodeResult } from "./result.ts";
import type { OpenCodeSettings } from "./settings.ts";

/** The report turn's one message to the model, on stdin. */
export const REPORT_TURN_PROMPT =
  "Your turns are used up and this is your last reply. Do not call any tool. Write your final report now, in the format your instructions give. If the work is not finished, say in the summary what is done and what is left.";

/** How the main OpenCode run ended. */
export interface MainRun {
  result: AgentResult;
  limit: LimitStop | null;
  tally: RunTally;
}

/** Whether the run gets its report turn. */
export function wantsReportTurn(
  settings: Pick<OpenCodeSettings, "maxTurns" | "maxUsd">,
  main: MainRun,
): boolean {
  if (!reservesReportTurn(settings) || main.tally.sessionId === null) return false;
  if (main.tally.turns >= settings.maxTurns) return false;
  if (reachesCap(main.tally, settings.maxUsd)) return false;
  if (main.limit === "max_turns") return true;
  return (
    main.result.status === "success" &&
    "problem" in parseRunReport(main.result.finalText)
  );
}

export interface ReportTurnOptions {
  /** The continued run: the image's command with `--session` and the report turn's config. */
  command: OpenCodeCommand;
  clock: StopClock;
  /** One event line added to a tally, priced as the main run's lines are. */
  addLine: (tally: RunTally, line: string) => RunTally;
  requestedTier: ServiceTier;
}

/** Runs the report turn and gives the run's result after it. */
export async function runReportTurn(
  main: MainRun,
  options: ReportTurnOptions,
): Promise<AgentResult> {
  let combined = main.tally;
  let own = EMPTY_TALLY;
  let end: ChildEnd | null = null;
  try {
    end = await runOpenCode(
      options.command,
      REPORT_TURN_PROMPT,
      (line) => {
        // Only the one step is counted, whatever follows it.
        if (own.turns === 0) {
          combined = options.addLine(combined, line);
          own = options.addLine(own, line);
        }
        return own.turns >= 1 && own.lastReason !== "stop" ? "stop" : undefined;
      },
      options.clock,
    );
  } catch {
    // The turn could not start: the main run's result stands.
  }
  const answered =
    end !== null &&
    openCodeResult(
      own,
      { exitCode: end.exitCode, limit: null, stoppedFromOutside: end.stopped },
      options.requestedTier,
    ).status === "success";
  if (answered) {
    return openCodeResult(
      { ...combined, error: null, finalText: own.finalText },
      { exitCode: 0, limit: null, stoppedFromOutside: false },
      options.requestedTier,
    );
  }
  const served = servedTier(combined.tiers);
  return {
    ...main.result,
    turns: combined.turns,
    costUsd: combined.costUsd,
    tokens: combined.tokens,
    ...(served === null ? {} : { serviceTierServed: served }),
  };
}

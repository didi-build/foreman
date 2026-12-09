// The run's dollar cap and turn limit, enforced by the wrapper (D-223). OpenCode has no dollar cap,
// and its `steps` setting only asks the model to stop (docs/spikes/opencode-runtime.md, check 2),
// so the wrapper checks after every model step and stops OpenCode before the next request.
// The proxy's request ceiling, its rejected-request ceiling and the Job deadline stay as the
// limits outside the agent's reach (ADR 0106 section 6).
//
// A Designer run with two turns or more keeps its last turn for its report (D-538): its main
// OpenCode run is held to one turn fewer, and the turn left is the report turn (./report-turn.ts).
// The dollar cap is the same for both. A Developer run, and a Designer run with one turn, are held
// to the run's whole turn limit, as before.
import type { AgentRole } from "../../adapters/agent-runtime/runtime.ts";
import type { RunTally } from "./events.ts";

export interface RunLimits {
  maxTurns: number;
  maxUsd: number;
}

export type LimitStop = "max_turns" | "max_budget";

/**
 * Whether the next request may pass the cap: the run's cost plus the latest step's cost reaches
 * it, since the next request rereads at least that context. The cap can still be passed by one
 * request.
 */
export function reachesCap(tally: RunTally, maxUsd: number): boolean {
  return tally.costUsd + tally.lastStepCostUsd >= maxUsd;
}

/**
 * Whether to stop after the latest step. A step that ended with the model's final answer
 * (`stop`) is let through: no further request follows. Otherwise the run stops when the next
 * request may pass the cap (`reachesCap`), or when it has used its turns.
 */
export function limitStop(tally: RunTally, limits: RunLimits): LimitStop | null {
  if (tally.turns === 0 || tally.lastReason === "stop") return null;
  if (reachesCap(tally, limits.maxUsd)) return "max_budget";
  if (tally.turns >= limits.maxTurns) return "max_turns";
  return null;
}

/** Whether the run keeps its last turn for its report (D-538): a Designer run of 2 turns or more. */
export function reservesReportTurn(settings: {
  role: AgentRole;
  maxTurns: number;
}): boolean {
  return settings.role === "designer" && settings.maxTurns >= 2;
}

/** The limits the main OpenCode run is held to: one turn fewer when the report turn is kept. */
export function mainRunLimits(settings: {
  role: AgentRole;
  maxTurns: number;
  maxUsd: number;
}): RunLimits {
  return {
    maxTurns: reservesReportTurn(settings) ? settings.maxTurns - 1 : settings.maxTurns,
    maxUsd: settings.maxUsd,
  };
}

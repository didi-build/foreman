// Test helpers for the weekly model test's cases, as src/core/routing-testing.ts holds routing's.
import { readBotFiles } from "../adapters/contracts-file/bot-files.ts";
import { readChatInstructions } from "../adapters/contracts-file/chat.ts";
import { evalLimits, type EvalRole } from "../core/model-eval.ts";
import { REHEARSAL_RUN_LIMITS, type RunLimits } from "../core/runs.ts";
import {
  loadCases,
  type CouncilCase,
  type EvalCase,
  type QaCase,
  type TriageCase,
} from "./cases.ts";
import { buildCaseRun, type RunFor } from "./inputs.ts";

export const allCases = loadCases();
export const bots = readBotFiles();
export const chatInstructions = readChatInstructions();

/** The jobs that answer with a verdict or a form from their bot file: Quality, Triage, Council. */
export type TaskCase = QaCase | TriageCase | CouncilCase;
export const taskCases = allCases.filter(
  (c): c is TaskCase => c.role === "qa" || c.role === "triage" || c.role === "council",
);

/** A case's run, as the test job builds it. */
export const runOfCase = <C extends EvalCase>(c: C, files = bots): RunFor<C> =>
  buildCaseRun(c, files, allCases, chatInstructions);

/** Each job's limits for one run, with the rehearsal's. */
export const rehearsalLimits = (role: EvalRole): RunLimits =>
  evalLimits(role, REHEARSAL_RUN_LIMITS);

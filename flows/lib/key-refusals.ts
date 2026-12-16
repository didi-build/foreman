// The run-end flow's step for a run the model provider refused for its key (N-125, D-568,
// src/core/key-refusals.ts), taken in the run-end steps (./council-runs.ts `runEndSteps`): the
// refusal is recorded on the run's item before the run's end, the item escalates with the
// trigger `key_refused:<run id>` once the end is recorded, and the Council pass on its topic
// sends it to Didi in place of a Council run. The run's own next steps
// then find the item waiting for Didi, so nothing runs again and nothing counts.
//
// The key's paths come from the role's bot file and the `shared_model_keys` setting (D-499),
// filled with the project's slug, as the task source reads the key (./tasks.ts). The runner does
// not know which one the run read, so the question names both. A malformed setting names only
// the project's own path. Never a key's value: nothing here reads a secret.
import { secretPathFor } from "../../src/adapters/contracts-file/bot-files.ts";
import { createEscalations, type EscalationMove } from "../../src/core/escalations.ts";
import {
  createKeyRefusals,
  isKeyRefusal,
  keyRefusalReason,
  keyRefusedRef,
  type KeyPaths,
} from "../../src/core/key-refusals.ts";
import {
  modelKeyPaths,
  readSharedModelKeys,
  SHARED_MODEL_KEYS,
} from "../../src/core/model-keys.ts";
import type { AgentRole, Run } from "../../src/core/store.ts";
import type { RunFailure } from "../../src/adapters/agent-runtime/run-failure.ts";
import type { FlowDeps } from "./compose.ts";

/** What the step did for a refused key; the Council pass on the item's topic follows it. */
export interface KeyRefusalStep {
  recorded: true;
  /** The escalation's move, for a run that is not the Council's. */
  escalation?: EscalationMove;
}

async function keyPathsFor(deps: FlowDeps, run: Run): Promise<KeyPaths | null> {
  const template = deps.bots[run.bot as AgentRole]?.keyPaths?.[run.provider];
  if (!template) return null;
  const project = await deps.store.getProject(run.projectId);
  if (!project) return null;
  const pathFor = (slug: string) => secretPathFor(template, slug);
  const shared = readSharedModelKeys(
    (await deps.store.getSetting(SHARED_MODEL_KEYS))?.value,
  );
  return modelKeyPaths(pathFor, project.slug, shared ?? null);
}

/**
 * Records the refusal when the run's failure is one, before the run's end is recorded. Null when
 * the run was not refused for its key, or has no item.
 */
export async function recordKeyRefusal(
  deps: FlowDeps,
  run: Run,
  failure: RunFailure | undefined,
): Promise<{ recorded: boolean; reason?: string } | null> {
  if (!failure || run.nodeId === null || !isKeyRefusal(failure.providerStatus)) {
    return null;
  }
  return createKeyRefusals(deps).record(run, {
    provider: run.provider,
    status: failure.providerStatus as number,
    ...(failure.providerType ? { type: failure.providerType } : {}),
    keyPaths: await keyPathsFor(deps, run),
  });
}

/**
 * Once the run's end is recorded: when a refusal is recorded for it, the escalation (not for a
 * Council run, whose item already waits for the Council). The caller then takes the Council pass
 * on the item's topic, which sends it to Didi. A repeated call asks again and writes nothing new.
 * Null when no refusal is recorded for the run.
 */
export async function afterKeyRefusal(
  deps: FlowDeps,
  runId: string,
): Promise<KeyRefusalStep | null> {
  const run = await deps.store.getRun(runId);
  if (!run || run.nodeId === null || run.endedAt === null) return null;
  const refused = await createKeyRefusals(deps).of(run);
  if (!refused) return null;
  const step: KeyRefusalStep = { recorded: true };
  if (run.bot !== "council") {
    const move = await createEscalations(deps).escalate(
      run.nodeId,
      { kind: "event", ref: keyRefusedRef(run.id) },
      keyRefusalReason(refused.bot, refused.refusal),
    );
    if (move) step.escalation = move;
  }
  return step;
}

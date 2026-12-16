// A run the model provider refused for its key (N-125, D-568). Neither a re-run nor the Council
// can fix a key, so such a run goes straight to Didi: no re-run, no failure count and no Council
// run. The runner, never an agent, decides it is one, from the provider's HTTP status the runtime
// kept (D-385, src/adapters/agent-runtime/run-failure.ts): 401 (the key is not valid) or 403 (the
// key may not use this model or account). Every other failure keeps its own rules.
//
// The refusal is recorded once per run as a runner `agent_report` on the run's item, under
// `key_refused:<run id>`, with the provider, its status and error type, the bot, and the paths the
// run's key is read at (the project's own, then the shared one, D-499). Never the key itself:
// the runner never reads it here. On a builder's, QA's or Triage's run the report asks to
// escalate, which `escalation_trigger_met` allows as any bot's written reason in the current
// state, and the escalation move carries the trigger `key_refused:<run id>`. On a Council run
// the item already waits for the Council, so the report only records the refusal. Either way the
// Council pass sends the escalation to Didi in place of a Council run (src/core/council.ts
// `next`, src/core/escalations.ts `keyRefused`), with a question that names the provider and
// the key's paths.
//
// Plain logic over an injected store, clock and id source (D-162). The kill switch and dry run
// record nothing.
import type { Clock, IdSource } from "./library.ts";
import type { Json, Run, Store, StoreOps, Transition } from "./store.ts";

const isObject = (value: unknown): value is { [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The provider statuses that mean the key itself was refused. */
export const KEY_REFUSED_STATUSES: readonly number[] = [401, 403];

/** The ref of the refusal's `agent_report`, and the trigger ref of its escalation move. */
export const KEY_REFUSED_PREFIX = "key_refused:";
export const keyRefusedRef = (runId: string): string => `${KEY_REFUSED_PREFIX}${runId}`;

/** The trigger ref prefix of the move to Didi for a refused key, followed by the run id. */
export const KEY_REFUSED_TO_DIDI_TRIGGER = "key_refused_to_didi:";

/** Where a run's key is read: the project's own path, then the shared one (D-499). */
export interface KeyPaths {
  own: string;
  shared?: string;
}

/** What the runtime kept of a refused run's cause, and where its key is read. */
export interface KeyRefusal {
  provider: string;
  status: number;
  /** The provider's error type, such as `authentication_error`, when it gave one. */
  type?: string;
  /** Null when the bot file names no key for the provider. */
  keyPaths: KeyPaths | null;
}

/** Whether a failed run's provider status means its key was refused. */
export function isKeyRefusal(providerStatus: number | undefined): boolean {
  return providerStatus !== undefined && KEY_REFUSED_STATUSES.includes(providerStatus);
}

/** The reason the refusal's report gives, and the escalation move records. */
export function keyRefusalReason(bot: string, refusal: KeyRefusal): string {
  const type = refusal.type ? `, ${refusal.type}` : "";
  return `the model provider ${refusal.provider} refused the ${bot} run's key (HTTP ${refusal.status}${type})`;
}

/** Didi's question: what was refused, and where the key is. Never the key's value. */
export function keyRefusalQuestion(bot: string, refusal: KeyRefusal): string {
  const where = !refusal.keyPaths
    ? "The bot file names no key path for this provider."
    : refusal.keyPaths.shared
      ? `The run reads the project's own key at ${refusal.keyPaths.own}, or the shared key at ${refusal.keyPaths.shared} when the project has none.`
      : `The run reads the key at ${refusal.keyPaths.own}.`;
  return `The model provider ${refusal.provider} refused the key for this item's ${bot} run (HTTP ${refusal.status}). A re-run or the Council cannot fix a key, so it was not tried again. ${where} Check or replace the key, then answer to run it again.`;
}

/** Reads a refusal back from its report's payload; null when it is not one. */
export function readKeyRefusal(
  payload: Json,
): { bot: string; refusal: KeyRefusal } | null {
  if (!isObject(payload) || !isObject(payload.keyRefused)) return null;
  const { bot, provider, status, type, keyPaths } = payload.keyRefused;
  if (typeof bot !== "string" || typeof provider !== "string") return null;
  if (typeof status !== "number") return null;
  let paths: KeyPaths | null = null;
  if (isObject(keyPaths) && typeof keyPaths.own === "string") {
    paths = {
      own: keyPaths.own,
      ...(typeof keyPaths.shared === "string" ? { shared: keyPaths.shared } : {}),
    };
  }
  return {
    bot,
    refusal: {
      provider,
      status,
      ...(typeof type === "string" ? { type } : {}),
      keyPaths: paths,
    },
  };
}

export interface KeyRefusalsOptions {
  store: Store;
  clock: Clock;
  ids: IdSource;
}

export function createKeyRefusals({ store, clock, ids }: KeyRefusalsOptions) {
  async function stopped(tx: StoreOps): Promise<"kill_switch" | "dry_run" | null> {
    if ((await tx.getSetting("kill_switch"))?.value === true) return "kill_switch";
    if ((await tx.getSetting("dry_run"))?.value !== false) return "dry_run";
    return null;
  }

  /** The run's refusal, when one is recorded. */
  async function of(run: Run): Promise<{ bot: string; refusal: KeyRefusal } | null> {
    if (run.nodeId === null) return null;
    const ref = keyRefusedRef(run.id);
    const report = (
      await store.listEvidence({ nodeId: run.nodeId, kind: "agent_report" })
    ).find((e) => e.ref === ref && e.recordedBy === "runner");
    return report ? readKeyRefusal(report.payload) : null;
  }

  return {
    /**
     * Records the run's refusal on its item, once. A run with no item records nothing. On a
     * Council run the report does not ask to escalate: the item already waits for the Council.
     */
    async record(
      run: Run,
      refusal: KeyRefusal,
    ): Promise<{ recorded: boolean; reason?: string }> {
      const nodeId = run.nodeId;
      if (nodeId === null) return { recorded: false, reason: "no_node" };
      const ref = keyRefusedRef(run.id);
      const reason = keyRefusalReason(run.bot, refusal);
      const refused = await store.transaction(async (tx) => {
        const stop = await stopped(tx);
        if (stop) return stop;
        if (!(await tx.getNodeForUpdate(nodeId))) return "no_node";
        const earlier = (await tx.listEvidence({ nodeId, kind: "agent_report" })).some(
          (e) => e.ref === ref,
        );
        if (earlier) return null;
        const keyRefused: { [key: string]: Json } = {
          bot: run.bot,
          provider: refusal.provider,
          status: refusal.status,
          ...(refusal.type ? { type: refusal.type } : {}),
          keyPaths: refusal.keyPaths
            ? {
                own: refusal.keyPaths.own,
                ...(refusal.keyPaths.shared ? { shared: refusal.keyPaths.shared } : {}),
              }
            : null,
        };
        await tx.insertEvidence({
          id: ids.next(),
          nodeId,
          runId: run.id,
          kind: "agent_report",
          ref,
          commitSha: null,
          payload:
            run.bot === "council"
              ? { reason, keyRefused }
              : { escalate: true, reason, keyRefused },
          recordedBy: "runner",
          recordedAt: clock.now(),
          supersedesId: null,
        });
        return null;
      });
      return refused ? { recorded: false, reason: refused } : { recorded: true };
    },

    of,

    /**
     * The refused run an escalation in the Council's state goes to Didi for, or null: the run
     * named by the move into the state (`key_refused:<run id>`), or the latest of the question's
     * Council runs whose key was refused.
     */
    async forEscalation(
      entered: Transition | undefined,
      councilRuns: readonly Run[],
    ): Promise<string | null> {
      const ref = entered?.triggerRef ?? "";
      if (ref.startsWith(KEY_REFUSED_PREFIX))
        return ref.slice(KEY_REFUSED_PREFIX.length);
      for (const run of [...councilRuns].reverse()) {
        if (run.endedAt !== null && (await of(run))) return run.id;
      }
      return null;
    },
  };
}

export type KeyRefusals = ReturnType<typeof createKeyRefusals>;

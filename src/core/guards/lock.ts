// The screen lock's guard (ADR 0120 sections 1 and 6, D-550). Didi approved built screens, and the
// runner checks at each head, in plain code, that CI drew every approved screen again pixel for
// pixel (src/core/screen-lock.ts). This guard reads the lock's record on the head: one
// `visual_comparison` with `method: "pixel_exact"`, recorded by the runner under its own ref,
// never an agent's words. It passes only when that record says every locked screen matches.
import type { Contracts, GuardCheck, GuardContext } from "../contracts.ts";
import { PIXEL_EXACT, screenLockRef } from "../screen-lock.ts";
import type { Json } from "../store.ts";
import {
  NO_HEAD,
  headCommit,
  latest,
  onCommit,
  readVisualComparison,
  result,
} from "./evidence.ts";

/** The guard's name in the registry and the contracts. */
export const LOCK_GUARD = "approved_screens_locked_on_head";

/**
 * The states whose move forward this guard holds, from the contracts: Finishing design. A
 * Designer run there finishes the approved option (D-550), so the runner sends the wrapper the
 * approved folder and not the commit it was captured at (D-548 point 4).
 */
export function finishingStates(
  contracts: Pick<Contracts, "transitions">,
): Set<string> {
  return new Set(
    contracts.transitions
      .filter((m) => !m.escalation && m.guards.includes(LOCK_GUARD))
      .map((m) => m.from),
  );
}

/** At most this many changed screens are named in the detail; the rest are counted. */
export const MAX_NAMED_SCREENS = 20;

const methodOf = (payload: Json): Json | undefined =>
  typeof payload === "object" && payload !== null && !Array.isArray(payload)
    ? payload.method
    : undefined;

/**
 * The approved screens are locked on the head commit: the runner's screen lock on the head (the
 * latest `visual_comparison` there under `runner:screen_lock:<head>`, recorded by the runner)
 * uses the method `pixel_exact`, passes, and says `match`. It fails closed with no lock on the
 * head (none recorded yet, or the lock refused to record), with a record it cannot read, and
 * when a locked screen differs; the detail then names each changed screen and render.
 */
export async function approvedScreensLockedOnHead(
  ctx: GuardContext,
): Promise<GuardCheck> {
  const head = await headCommit(ctx);
  if (!head) return result(LOCK_GUARD, false, [], NO_HEAD);
  const lock = latest(
    (await onCommit(ctx, "visual_comparison", head.sha)).filter(
      (e) => e.recordedBy === "runner" && e.ref === screenLockRef(head.sha),
    ),
  );
  if (!lock) {
    return result(LOCK_GUARD, false, [], `no screen lock recorded on head ${head.sha}`);
  }
  const payload = readVisualComparison(lock.payload);
  if (!payload || methodOf(lock.payload) !== PIXEL_EXACT) {
    return result(LOCK_GUARD, false, [lock.id], "malformed screen lock payload");
  }
  if (payload.pass && payload.outcome === "match") {
    return result(
      LOCK_GUARD,
      true,
      [lock.id],
      `every approved screen renders as approved on head ${head.sha}`,
    );
  }
  const changed = payload.components
    .filter((c) => c.result !== "match")
    .map((c) => `${c.component} (${c.variant})`);
  const named = changed.slice(0, MAX_NAMED_SCREENS).join(", ");
  const more =
    changed.length > MAX_NAMED_SCREENS
      ? ` and ${changed.length - MAX_NAMED_SCREENS} more`
      : "";
  return result(
    LOCK_GUARD,
    false,
    [lock.id],
    `approved screens changed on head ${head.sha}: ${changed.length > 0 ? `${named}${more}` : "(none named)"}`,
  );
}

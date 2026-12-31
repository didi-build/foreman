// Which model does a tested job, as Didi changes it in the app (ADR 0132, D-667). What a job may use
// is the database's own answer (migration 0069), because the app's role is on the internet.
import type { AppModelInUse } from "./app-team.ts";
import { EVAL_ROLES } from "./model-eval.ts";

const isText = (value: unknown): value is string =>
  typeof value === "string" && value.length >= 1 && value.length <= 200;

/** Reads what the app sent: one job and the model for it. Null for anything else. */
export function modelChange(fields: Record<string, unknown>): AppModelInUse | null {
  const { model } = fields;
  const job = EVAL_ROLES.find((role) => role === fields.job);
  return job !== undefined && isText(model) ? { job, model } : null;
}

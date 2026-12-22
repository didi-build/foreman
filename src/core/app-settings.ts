// The settings Didi changes in the app (ADR 0129, D-601), by the names the app's workspace uses. The
// database checks the same bounds again (migration 0052), because the app's role is on the internet.
import { PAUSED_PROJECTS_KEY } from "./project-pause.ts";
import type { Json } from "./store.ts";

/** One change, as `factory.app_change_setting` takes it. */
export interface SettingChange {
  key: string;
  value: Json;
}

const NUMBERS: Record<
  string,
  { key: string; min: number; max: number; isWhole: boolean }
> = {
  stuckAfterMinutes: {
    key: "stall_phone_alert_after_minutes",
    min: 5,
    max: 1440,
    isWhole: true,
  },
  failedTries: { key: "failure_threshold", min: 1, max: 10, isWhole: true },
  dailySpendUsd: { key: "daily_spend_call_usd", min: 1, max: 1000, isWhole: false },
};

/**
 * Reads what the app sent: `paused` for everything or, with a `projectId`, for one project, or one of
 * the three numbers. Null for anything else.
 */
export function settingChange(fields: Record<string, unknown>): SettingChange | null {
  const { name, value, projectId } = fields;
  if (name === "paused") {
    if (typeof value !== "boolean") return null;
    if (projectId === undefined) return { key: "kill_switch", value };
    return typeof projectId === "string"
      ? { key: PAUSED_PROJECTS_KEY, value: { projectId, paused: value } }
      : null;
  }
  if (typeof name !== "string" || !Object.hasOwn(NUMBERS, name)) return null;
  const { key, min, max, isWhole } = NUMBERS[name]!;
  const isValid =
    projectId === undefined &&
    typeof value === "number" &&
    value >= min &&
    value <= max &&
    (!isWhole || Number.isInteger(value));
  return isValid ? { key, value } : null;
}

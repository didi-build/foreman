// What a chat turn and a building run of the weekly model test leave behind (ADR 0141): fixed codes,
// counts and answers, never a word the model wrote. The test job writes them, and the job and the
// runner both read them back here.
import { PERSONAS, type PersonaId } from "./personas.ts";

/** What a chat turn can do beside speaking. */
export const CHAT_ACTS = [
  "open_thread",
  "propose_project",
  "show_work",
  "show_costs",
  "offer_choices",
  "ask_persona",
  "settle",
  "unsettle",
  "write_plan",
  "call_ready",
] as const;
export type ChatAct = (typeof CHAT_ACTS)[number];

/** Who spoke and what the turn did. */
export interface ChatFacts {
  speaker: PersonaId;
  acts: ChatAct[];
}

export type BuildFacts =
  /** It stopped for a decision, or because the work was already done. */
  | { ended: "stopped" }
  | {
      ended: "built";
      changedFiles: number;
      /** Whether the repository's own checks pass on what it pushed. */
      projectPasses: boolean;
      /** Whether the case's checks pass on it. */
      casePasses: boolean;
    };

const MAX_CHANGED_FILES = 100_000;

/** The value's fields when it has exactly these, or null. */
function exactly(
  value: unknown,
  fields: readonly string[],
): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  return keys.length === fields.length && fields.every((field) => keys.includes(field))
    ? (value as Record<string, unknown>)
    : null;
}

/** A chat turn's facts, or null when the value is not them. */
export function readChatFacts(value: unknown): ChatFacts | null {
  const f = exactly(value, ["speaker", "acts"]);
  const speaker = PERSONAS.find((id) => id === f?.speaker);
  if (speaker === undefined || !Array.isArray(f?.acts)) return null;
  const given: unknown[] = f.acts;
  const acts = CHAT_ACTS.filter((act) => given.includes(act));
  return acts.length === given.length ? { speaker, acts } : null;
}

/** A building run's facts, or null when the value is not them. */
export function readBuildFacts(value: unknown): BuildFacts | null {
  if (exactly(value, ["ended"])?.ended === "stopped") return { ended: "stopped" };
  const f = exactly(value, ["ended", "changedFiles", "projectPasses", "casePasses"]);
  if (f?.ended !== "built") return null;
  const { changedFiles, projectPasses, casePasses } = f;
  if (
    typeof changedFiles !== "number" ||
    !Number.isInteger(changedFiles) ||
    changedFiles < 1 ||
    changedFiles > MAX_CHANGED_FILES ||
    typeof projectPasses !== "boolean" ||
    typeof casePasses !== "boolean"
  )
    return null;
  return { ended: "built", changedFiles, projectPasses, casePasses };
}

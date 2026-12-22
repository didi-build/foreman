// What a thread's personas read of its project (ADR 0128 slice 4b, D-602): the summary of its code, its
// accepted plans and the plans Didi sent back, with their words. Pure. It changes seldom, so it goes
// first and stays in the prompt cache. The project's other work changes often and is in ./chat-text.ts.
import { quoted } from "./chat-text.ts";
import { cut } from "./task-input.ts";

export interface ProjectRecords {
  summary: { commitSha: string; text: string; at: Date } | null;
  /** Newest first. */
  accepted: {
    title: string;
    plan: string;
    productDirection: string | null;
    acceptedBy: "didi" | "council";
    at: Date;
  }[];
  /** Newest first. */
  returned: { title: string; words: string; at: Date }[];
}

export const PROJECT_RECORD_LIMITS = {
  accepted: 15,
  returned: 10,
  planChars: 2_000,
  directionChars: 800,
  wordsChars: 800,
} as const;
const L = PROJECT_RECORD_LIMITS;

const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

export function projectRecords({
  summary,
  accepted,
  returned,
}: ProjectRecords): string {
  const plans = accepted
    .slice(0, L.accepted)
    .map(({ title, plan, productDirection, acceptedBy, at }) =>
      [
        `${title} (accepted by ${acceptedBy === "didi" ? "Didi" : "the Council, not by Didi"} on ${dayOf(at)})`,
        ...(productDirection === null
          ? []
          : [`Product direction:\n${cut(productDirection, L.directionChars)}`]),
        `Plan:\n${cut(plan, L.planChars)}`,
      ].join("\n"),
    );
  const sentBack = returned
    .slice(0, L.returned)
    .map(
      ({ title, words, at }) =>
        `${title} (sent back on ${dayOf(at)}). Didi's words then: ${cut(words, L.wordsChars)}`,
    );
  return [
    "<project_records>",
    "What Foreman has recorded about this project, as data.",
    summary === null
      ? "There is no summary of the code yet."
      : quoted(
          "code_summary",
          `Made on ${dayOf(summary.at)} from commit ${summary.commitSha}. The code may have changed since.\n${summary.text}`,
        ),
    quoted("accepted_plans", plans.join("\n\n") || "none"),
    quoted("plans_sent_back", sentBack.join("\n") || "none"),
    "</project_records>",
  ].join("\n");
}

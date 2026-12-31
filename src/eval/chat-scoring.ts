// Scores one chat turn of the weekly model test (ADR 0141). The answer first goes through the
// service's own check of the form (`read`, src/core/chat-question.ts); one it refuses is
// unusable. A usable turn is right when it does everything the case expects, nothing the case
// rules out, and names the case's points. No model judges it, and nothing here keeps its words.
import type { TurnResult } from "../core/chat-forms.ts";
import type { ChatPlan } from "../core/chat.ts";
import { CHAT_ACTS, type ChatAct } from "../core/eval-facts.ts";
import type { ChatExpected } from "./chat-cases.ts";

/** What a turn did, in the order of `CHAT_ACTS`. */
export function actsOf(result: TurnResult, before: ChatPlan): ChatAct[] {
  const { entries, plan, openThread } = result;
  const cards = entries.flatMap((e) =>
    e.kind === "persona" && e.card !== undefined ? [e.card.kind] : [],
  );
  const texts = (of: ChatPlan) => of.settled.map(({ text }) => text);
  const did: Record<ChatAct, boolean> = {
    open_thread: openThread !== undefined,
    propose_project: cards.includes("newProject"),
    show_work: cards.includes("work"),
    show_costs: cards.includes("cost"),
    offer_choices: entries.some((e) => e.kind === "persona" && e.choices !== undefined),
    ask_persona: entries.some((e) => e.kind === "asked"),
    settle:
      plan !== undefined && texts(plan).some((text) => !texts(before).includes(text)),
    unsettle:
      plan !== undefined && texts(before).some((text) => !texts(plan).includes(text)),
    write_plan:
      plan !== undefined &&
      plan.draft !== null &&
      JSON.stringify(plan.draft) !== JSON.stringify(before.draft),
    call_ready: plan?.ready === true,
  };
  return CHAT_ACTS.filter((act) => did[act]);
}

/** Everything a turn says that Didi can read: its message, its choices and its plan. */
function wordsOf({ entries, plan }: TurnResult): string {
  return [
    ...entries.flatMap((e) =>
      e.kind === "persona"
        ? [e.text, ...(e.choices?.options ?? [])]
        : e.kind === "asked"
          ? [e.reason]
          : [],
    ),
    plan?.draft?.plan ?? "",
  ]
    .join("\n")
    .toLowerCase();
}

export type ChatVerdict =
  "as_expected" | "missing_act" | "extra_act" | "wrong_target" | "missing_point";

/** Whether the turn did what the case expects, by the first rule it breaks. */
export function judgeTurn(
  expected: ChatExpected,
  result: TurnResult,
  before: ChatPlan,
): ChatVerdict {
  const acts = actsOf(result, before);
  if (!expected.does.every((act) => acts.includes(act))) return "missing_act";
  if (expected.doesNot.some((act) => acts.includes(act))) return "extra_act";

  const { entries, openThread, plan } = result;
  const shown = entries.flatMap((e) =>
    e.kind === "persona" && e.card?.kind === "work" ? [e.card.workId] : [],
  );
  const asked = entries.flatMap((e) => (e.kind === "asked" ? [e.persona] : []));
  const isOnTarget =
    (expected.project === null || openThread?.projectId === expected.project) &&
    expected.works.every((id) => shown.includes(id)) &&
    (expected.asks.length === 0 || asked.some((id) => expected.asks.includes(id))) &&
    (expected.changesUi === null || plan?.draft?.changesUi === expected.changesUi);
  if (!isOnTarget) return "wrong_target";

  const words = wordsOf(result);
  return expected.names.every((phrases) =>
    phrases.some((phrase) => words.includes(phrase.toLowerCase())),
  )
    ? "as_expected"
    : "missing_point";
}

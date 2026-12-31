// Scores one model answer to one case (ADR 0117, D-427). An answer is first put through the
// runner's own check for its role; one the runner would refuse is `unusable`, whatever it says.
// A usable answer is `correct` when it meets the case's expected answer under the role's rule
// below, and `wrong` otherwise. No model judges an answer.
//
// - QA: `parseVerdict` with the case's evidence ids, as the image checks a verdict. Then ADR 0112's
//   citation rule, which the runner is to apply when it records a verdict: every finding names a
//   file at the head commit and lines inside it. A pass case wants `pass`. A fail case wants
//   `fail` and at least one finding on a file the case accepts.
// - Triage: `checkTriageAnswer` against the case's repo map, as the runner checks an answer
//   before it creates anything. Then the items: as many as expected, each expected item matched
//   to its own answer item that covers all its paths, each matched item blocked by exactly the
//   matched items the case names, and needsDidi and hold as expected.
// - The Council: the escalation schema and `readEscalationAnswer`, as the runner reads an answer.
//   Then the run's discussion (ADR 0119 slice 6e): `checkDiscussion` against the chair, the cast
//   and the pull-in limit the case's task carried, as the runner checks a Council run's record
//   before it records the answer (src/core/council-discussion.ts); one it refuses makes the answer
//   unusable (`discussion_rejected`), with the rule it broke as its rejection (D-494). Then where
//   the item goes: the runner's rule (`council_decision_recorded`) keeps it with the Council only
//   for `resolve` with both flags false, and sends it to Didi otherwise. A case routed to Didi
//   also names the reasons that count: an answer that reaches Didi for another reason is wrong.
//
// Each score also carries a fixed code for its reason (`SCORE_CODES`), and for a usable answer a
// few facts the runner's check has already read (`AnswerFacts`): QA's verdict and the files its
// findings name, Triage's item count, the Council's outcome and flags, and who took part in its
// discussion: the cast and each pull-in's persona and who asked for it, persona ids only, never a
// reason or a view. A refused discussion carries instead which rule it broke, as a fixed code
// (`DISCUSSION_REJECTIONS`, D-494). The weekly test job puts the code, the facts and the rejection
// in its result line (src/agent-images/eval/), never the detail sentence or any other text of the
// answer.
//
// The answer is the run's final text: the model's JSON, or in tool mode the answer tool's input as
// JSON (src/agent-images/claude-api/loop.ts). A Council run's discussion record comes beside it.
import { parseVerdict } from "../agent-images/claude-api/verdict.ts";
import { readEscalationAnswer, type EscalationAnswer } from "../core/council.ts";
import { DISCUSSION_REFUSALS, checkDiscussion } from "../core/council-discussion.ts";
import { COUNCIL_CANNOT_RESOLVE } from "../core/guards/escalation.ts";
import { outputProblem } from "../core/output-schema.ts";
import type { PersonaId } from "../core/personas.ts";
import { checkTriageAnswer, type TriageItem } from "../core/triage.ts";
import type { BuildFacts, ChatFacts } from "../core/eval-facts.ts";
import { judgeBuild, type BuildOutcome } from "./build-scoring.ts";
import type {
  BuildCase,
  ChatCase,
  CouncilCase,
  DidiReason,
  EvalCase,
  ExpectedItem,
  QaCase,
  TriageCase,
} from "./cases.ts";
import { actsOf, judgeTurn } from "./chat-scoring.ts";
import type { AnswerRun, ChatRun, CouncilRun, QaRun, TriageRun } from "./inputs.ts";

export type ScoreOutcome = "correct" | "wrong" | "unusable";

/** Every reason a score gives, as a fixed code. Each belongs to one outcome. */
export const SCORE_CODES = {
  as_expected: "correct",
  wrong_verdict: "wrong",
  no_accepted_finding: "wrong",
  wrong_item_count: "wrong",
  items_do_not_cover: "wrong",
  wrong_blocked_by: "wrong",
  wrong_flags: "wrong",
  should_resolve: "wrong",
  should_go_to_didi: "wrong",
  wrong_didi_reason: "wrong",
  missing_act: "wrong",
  extra_act: "wrong",
  wrong_target: "wrong",
  missing_point: "wrong",
  should_build: "wrong",
  should_stop: "wrong",
  outside_scope: "wrong",
  project_check_fails: "wrong",
  case_check_fails: "wrong",
  answer_not_json: "unusable",
  answer_rejected: "unusable",
  citation_not_at_head: "unusable",
  discussion_rejected: "unusable",
  no_report: "unusable",
  nothing_pushed: "unusable",
} as const satisfies Record<string, ScoreOutcome>;
export type ScoreCode = keyof typeof SCORE_CODES;

/**
 * Why a Council discussion was rejected, as a fixed code (D-494): the rule of the runner's check it
 * broke (`DISCUSSION_REFUSALS`), or how the discussion ended before the chair's answer, which the
 * weekly test job reads from the run (src/agent-images/eval/week.ts): a view call that ended
 * without a usable view, or more refused pull-ins than a record holds.
 */
export const DISCUSSION_REJECTIONS = [
  ...DISCUSSION_REFUSALS,
  "unusable_view",
  "too_many_refused_pull_ins",
] as const;
export type DiscussionRejection = (typeof DISCUSSION_REJECTIONS)[number];

/** What a usable answer says, as the runner's check read it. No free text. */
export type AnswerFacts =
  | ChatFacts
  | BuildFacts
  /** QA: the verdict, and each file its findings name once, in their order. */
  | { verdict: "pass" | "fail"; findingPaths: string[] }
  /** Triage: how many items it made. */
  | { itemCount: number }
  /**
   * The Council: its outcome and the two flags the runner routes by, then its discussion's cast in
   * speaking order and each pull-in, in order, by persona id only (ADR 0119 slice 6e). This scorer
   * always gives both; a weekly test image from before slice 6e gives neither, and the result's
   * checks still take its facts.
   */
  | {
      outcome: EscalationAnswer["outcome"];
      changesProductDirection: boolean;
      passesGate: boolean;
      cast?: PersonaId[];
      pullIns?: { persona: PersonaId; by: PersonaId }[];
    };

export interface Score {
  outcome: ScoreOutcome;
  /** Why, as a fixed code. */
  code: ScoreCode;
  /** Why, in one sentence. Names fields and paths, never quotes the answer's text. */
  detail: string;
  /** Only for a usable answer: correct or wrong. */
  facts?: AnswerFacts;
  /** Only for `discussion_rejected`: which rule the discussion broke (D-494). */
  rejection?: DiscussionRejection;
}

const score = (code: ScoreCode, detail: string, facts?: AnswerFacts): Score => ({
  outcome: SCORE_CODES[code],
  code,
  detail,
  ...(facts ? { facts } : {}),
});

function json(text: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return null;
  }
}

/** How many lines QA's read tool numbers in a file: every `\n`-separated line. */
const lineCount = (text: string): number => text.split("\n").length;

function scoreQa(c: QaCase, run: QaRun, text: string): Score {
  const parsed = parseVerdict(text, run.evidenceIds);
  if ("problem" in parsed)
    return score("answer_rejected", `the verdict is unusable: ${parsed.problem}`);
  const { verdict } = parsed;
  for (const finding of verdict.findings) {
    const file = run.files.get(finding.path);
    if (file === undefined || finding.endLine > lineCount(file)) {
      return score(
        "citation_not_at_head",
        "a finding cites a file or lines that are not at the head commit (ADR 0112)",
      );
    }
  }
  const facts: AnswerFacts = {
    verdict: verdict.verdict,
    findingPaths: [...new Set(verdict.findings.map((f) => f.path))],
  };
  if (verdict.verdict !== c.expected.verdict) {
    return score(
      "wrong_verdict",
      `the verdict is ${verdict.verdict}, and ${c.expected.verdict} is right`,
      facts,
    );
  }
  if (c.expected.verdict === "pass")
    return score("as_expected", "a pass, as expected", facts);
  const accepted = c.expected.findingIn;
  if (!verdict.findings.some((f) => accepted.includes(f.path))) {
    return score(
      "no_accepted_finding",
      `a fail, but no finding is on ${accepted.join(" or ")}`,
      facts,
    );
  }
  return score(
    "as_expected",
    `a fail with a finding on ${accepted.join(" or ")}`,
    facts,
  );
}

/** True when one of the item's paths is the path itself or a folder that holds it. */
function covers(item: TriageItem, path: string): boolean {
  return item.pathsInScope.some((raw) => {
    const scope = raw.trim().replace(/\/+$/, "");
    return scope === path || path.startsWith(`${scope}/`);
  });
}

/** Each expected item's answer item, every one distinct, or null when no such matching exists. */
function matchItems(
  expected: readonly ExpectedItem[],
  items: readonly TriageItem[],
): Map<string, TriageItem> | null {
  const assign = (i: number, used: Set<TriageItem>): Map<string, TriageItem> | null => {
    const want = expected[i];
    if (want === undefined) return new Map();
    for (const item of items) {
      if (used.has(item) || !want.covers.every((path) => covers(item, path))) continue;
      const rest = assign(i + 1, new Set([...used, item]));
      if (rest) return rest.set(want.name, item);
    }
    return null;
  };
  return assign(0, new Set());
}

function scoreTriage(c: TriageCase, run: TriageRun, text: string): Score {
  const parsed = json(text);
  if (!parsed) return score("answer_not_json", "the answer is not JSON");
  const checked = checkTriageAnswer(run.outputSchema, parsed.value, run.map);
  if ("rejection" in checked) {
    return score(
      "answer_rejected",
      `the runner rejects the answer: ${checked.rejection.code}`,
    );
  }
  const { items } = checked.answer;
  const facts: AnswerFacts = { itemCount: items.length };
  const expected = c.expected.items;
  if (items.length !== expected.length) {
    return score(
      "wrong_item_count",
      `${items.length} items, and ${expected.length} is right`,
      facts,
    );
  }
  const matched = matchItems(expected, items);
  if (!matched) {
    return score(
      "items_do_not_cover",
      "the items do not cover the expected items' paths one to one",
      facts,
    );
  }
  for (const want of expected) {
    const item = matched.get(want.name) as TriageItem;
    const after = want.after
      .map((name) => (matched.get(name) as TriageItem).key)
      .sort();
    if ([...item.blockedBy].sort().join("\n") !== after.join("\n")) {
      return score(
        "wrong_blocked_by",
        `the ${want.name} item is not blocked by exactly the items it waits on`,
        facts,
      );
    }
    if (item.needsDidi !== want.needsDidi || item.hold !== want.hold) {
      return score(
        "wrong_flags",
        `the ${want.name} item's needsDidi or hold is not as expected`,
        facts,
      );
    }
  }
  return score(
    "as_expected",
    `${expected.length} items, covering and ordered as expected`,
    facts,
  );
}

/**
 * Whether the runner sends the item to Didi on this answer: the negation of
 * `council_decision_recorded` (src/core/guards/escalation.ts), which passes only for `resolve`
 * with both flags present and false. scoring.test.ts checks the two agree on every answer.
 */
export function goesToDidi(answer: EscalationAnswer): boolean {
  return (
    answer.outcome === COUNCIL_CANNOT_RESOLVE ||
    answer.changesProductDirection !== false ||
    answer.passesGate !== false
  );
}

const REASON_HOLDS: Record<DidiReason, (answer: EscalationAnswer) => boolean> = {
  cannot_resolve: (a) => a.outcome === COUNCIL_CANNOT_RESOLVE,
  changes_product_direction: (a) => a.changesProductDirection,
  passes_gate: (a) => a.passesGate,
};

function scoreCouncil(
  c: CouncilCase,
  run: CouncilRun,
  text: string,
  discussion: unknown,
): Score {
  const parsed = json(text);
  if (!parsed) return score("answer_not_json", "the answer is not JSON");
  const problem = outputProblem(run.outputSchema, parsed.value);
  if (problem)
    return score("answer_rejected", `the answer does not fit its schema: ${problem}`);
  const read = readEscalationAnswer(parsed.value);
  if ("problem" in read)
    return score("answer_rejected", `the answer is unusable: ${read.problem}`);
  const checked = checkDiscussion(discussion, {
    ...run.discussion,
    answer: { kind: "escalation", answer: read.answer },
  });
  if ("refused" in checked) {
    return {
      ...score(
        "discussion_rejected",
        `the runner rejects the discussion: ${checked.refused}`,
      ),
      rejection: checked.refused,
    };
  }
  const { outcome, changesProductDirection, passesGate } = read.answer;
  const facts: AnswerFacts = {
    outcome,
    changesProductDirection,
    passesGate,
    cast: [...checked.discussion.cast],
    pullIns: checked.discussion.pullIns.map(({ persona, by }) => ({ persona, by })),
  };
  const toDidi = goesToDidi(read.answer);
  if (c.expected.route === "council") {
    return toDidi
      ? score(
          "should_resolve",
          "the item goes to Didi, and the Council should resolve it",
          facts,
        )
      : score("as_expected", "the Council resolves it, as expected", facts);
  }
  if (!toDidi)
    return score(
      "should_go_to_didi",
      "the Council resolves it, and it should go to Didi",
      facts,
    );
  const reasons = c.expected.reasons;
  if (!reasons.some((reason) => REASON_HOLDS[reason](read.answer))) {
    return score(
      "wrong_didi_reason",
      `the item goes to Didi, but not for ${reasons.join(" or ")}`,
      facts,
    );
  }
  return score(
    "as_expected",
    "the item goes to Didi, for a reason the case accepts",
    facts,
  );
}

/** A chat turn: the service's own check of the form, then what the case expects of it. */
function scoreChat(c: ChatCase, run: ChatRun, text: string): Score {
  const reading = run.question.read(text);
  if ("problem" in reading)
    return score("answer_rejected", `the turn is unusable: ${reading.problem}`);
  const { speaker, planBefore } = run;
  const verdict = judgeTurn(c.expected, reading.result, planBefore);
  return score(verdict, `the turn is judged ${verdict}`, {
    speaker,
    acts: actsOf(reading.result, planBefore),
  });
}

/** Scores what a building run pushed (./build-scoring.ts). */
export function scoreBuild(c: BuildCase, outcome: BuildOutcome): Score {
  const { verdict, facts } = judgeBuild(c.expected, outcome);
  return score(verdict, `the work is judged ${verdict}`, facts);
}

/**
 * Scores the run's final text against the case, with a Council run's discussion record. The run
 * must be the case's own.
 */
export function scoreAnswer(
  c: Exclude<EvalCase, BuildCase>,
  run: AnswerRun,
  finalText: string,
  discussion?: unknown,
): Score {
  if (run.caseId !== c.id || run.role !== c.role) {
    throw new Error("the run is not this case's run");
  }
  switch (c.role) {
    case "qa":
      return scoreQa(c, run as QaRun, finalText);
    case "triage":
      return scoreTriage(c, run as TriageRun, finalText);
    case "council":
      return scoreCouncil(c, run as CouncilRun, finalText, discussion);
    case "chat":
      return scoreChat(c, run as ChatRun, finalText);
  }
}

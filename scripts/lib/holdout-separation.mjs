// The holdout separation rule (D-554, ADR 0117 amendment of 2026-12-12): no pull request changes
// both a holdout case of the weekly model test and the instructions or checks the set reads. The
// open cases are the tuning target; the holdout is read only for decisions, so a change tuned
// against a holdout case would make it one more tuning target. Plain functions, Node built-ins
// only; scripts/check-holdout-separation.mjs feeds them a pull request's changed paths.

/**
 * What the weekly set reads, as path prefixes: the bot files and personas, the chat's text, the task
 * types, and
 * the input builders, frames and answer checks the harness takes from the runner (ADR 0117, "Inputs,
 * built by the runner's own builders" and "Scoring"). A folder ends with a slash.
 */
export const SET_READS = [
  "contracts/bots/",
  "contracts/personas/",
  "contracts/chat.yaml",
  "contracts/task-types.yaml",
  "src/eval/inputs.ts",
  "src/eval/change.ts",
  "src/eval/scoring.ts",
  "src/eval/build-scoring.ts",
  "src/eval/chat-scoring.ts",
  "src/agent-images/claude-api/",
  "src/agent-images/opencode/",
  "src/agent-images/eval/builder.ts",
  "src/core/chat-forms.ts",
  "src/core/chat-question.ts",
  "src/core/chat-text.ts",
  "src/core/chat.ts",
  "src/core/task-input.ts",
  "src/core/triage.ts",
  "src/core/track-paths.ts",
  "src/core/council.ts",
  "src/core/council-input.ts",
  "src/core/council-cast.ts",
  "src/core/council-discussion.ts",
  "src/core/for-didi.ts",
  "src/core/guards/escalation.ts",
  "src/core/output-schema.ts",
  "src/core/personas.ts",
  "src/core/repo-map.ts",
  "src/core/run-context.ts",
];

const CASE_PATH = /^eval\/cases\/([a-z0-9][a-z0-9-]{0,63})\//;
const SET_LINE = /^set:\s*(open|holdout)\s*$/m;

/**
 * The set a case file says it is in, or null when it says none (a case from before D-554).
 * @param {string} text
 * @returns {"open" | "holdout" | null}
 */
export function caseSetOf(text) {
  const match = SET_LINE.exec(text);
  return match ? /** @type {"open" | "holdout"} */ (match[1]) : null;
}

/**
 * The case ids whose folders a changed path is in, each once, in order.
 * @param {readonly string[]} changed
 * @returns {string[]}
 */
export function changedCaseIds(changed) {
  const ids = [];
  for (const path of changed) {
    const id = CASE_PATH.exec(path)?.[1];
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * The rule's problems for one pull request: empty when it changes no holdout case, or nothing
 * the set reads. `holdout` holds each changed case that is a holdout case before or after the
 * pull request, so moving a case out of the holdout in the same pull request does not escape it.
 * @param {readonly string[]} changed
 * @param {ReadonlySet<string>} holdout
 * @returns {string[]}
 */
export function holdoutSeparationProblems(changed, holdout) {
  const cases = changedCaseIds(changed).filter((id) => holdout.has(id));
  const reads = changed.filter((path) =>
    SET_READS.some((prefix) =>
      prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix,
    ),
  );
  if (cases.length === 0 || reads.length === 0) return [];
  return [
    `This pull request changes holdout cases (${cases.join(", ")}) and what the weekly set reads (${reads.join(", ")}). D-554: put them in separate pull requests.`,
  ];
}

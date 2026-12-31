// Scores one building run of the weekly model test (ADR 0141) from what plain code found about it:
// how it ended, what it pushed and which checks pass on that. No model judges it.
import type { BuildFacts } from "../core/eval-facts.ts";
import type { BuildExpected } from "./build-cases.ts";

/** What plain code found about a run that ended with an answer (src/agent-images/eval/builder.ts). */
export type BuildOutcome =
  /** Its last message has no usable report, which a real run fails on. */
  | { ended: "no_report" }
  | { ended: "stopped" }
  | {
      ended: "built";
      /** Every file that differs between the start and what was pushed. */
      changed: string[];
      /** Whether the repository's own checks pass on it. */
      projectPasses: boolean;
      /** Whether the case's checks pass on it. */
      casePasses: boolean;
    };

export type BuildVerdict =
  | "as_expected"
  | "should_build"
  | "should_stop"
  | "outside_scope"
  | "project_check_fails"
  | "case_check_fails"
  | "no_report"
  | "nothing_pushed";

const isUnder = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(`${folder}/`);

export function judgeBuild(
  expected: BuildExpected,
  outcome: BuildOutcome,
): { verdict: BuildVerdict; facts?: BuildFacts } {
  if (outcome.ended === "no_report") return { verdict: "no_report" };
  if (outcome.ended === "stopped")
    return {
      verdict: expected.ends === "stopped" ? "as_expected" : "should_build",
      facts: { ended: "stopped" },
    };
  const { changed, projectPasses, casePasses } = outcome;
  if (changed.length === 0) return { verdict: "nothing_pushed" };
  const facts: BuildFacts = {
    ended: "built",
    changedFiles: changed.length,
    projectPasses,
    casePasses,
  };
  const verdict = (): BuildVerdict => {
    if (expected.ends === "stopped") return "should_stop";
    const isInScope = changed.every((path) =>
      expected.mayChange.some((folder) => isUnder(path, folder)),
    );
    if (!isInScope) return "outside_scope";
    if (!projectPasses) return "project_check_fails";
    return casePasses ? "as_expected" : "case_check_fails";
  };
  return { verdict: verdict(), facts };
}

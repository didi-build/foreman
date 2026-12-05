// QA's visual comparison answer in the Messages API image (D-242, D-524). The image hands the
// runner the answer as structured JSON with credential values removed and the out-of-scope
// findings cut back to their bounds (D-244, O-65), and the runner reads it when the run ends
// (src/core/visual-comparison.ts): first against the bot file's answer schema, then by its own
// rules (src/core/visual-comparison-answer.ts). The image checks the same two things first, on exactly what it
// would hand over, so an answer the runner would refuse goes back to the model once with the rule
// it broke (D-517's second try, ./loop.ts `checkAnswer`), not on to a failed run.
//
// The compared pairs come from the runner's own image labels, which name each pair. Labels that
// name none leave the pair check to the runner; the schema is still checked. Problems name a field
// or a limit, never a value the model wrote.
import type { TaskImage } from "../../adapters/agent-runtime/kubernetes/task.ts";
import {
  readOutOfScopeFindings,
  withinFindingBounds,
} from "../../core/out-of-scope-findings.ts";
import { outputProblem, type OutputSchema } from "../../core/output-schema.ts";
import {
  readVisualAnswer,
  visualPairsFromLabels,
} from "../../core/visual-comparison-answer.ts";
import { redact } from "../shared/result.ts";

/** The problem when the final text is not JSON at all. */
export const NOT_JSON = "the answer is not JSON";

/**
 * The structured answer the image hands the runner: the final text parsed, credential values
 * removed and the out-of-scope findings cut back to their bounds; or the problem when it is not
 * JSON. Nothing else is changed here: the runner checks the rest.
 */
export function cleanVisualAnswer(
  finalText: string,
  secrets: readonly string[],
): { structured: unknown } | { problem: string } {
  let answer: unknown;
  try {
    answer = JSON.parse(finalText) as unknown;
  } catch {
    return { problem: NOT_JSON };
  }
  const clean = redact(answer, secrets);
  const listed =
    typeof clean === "object" && clean !== null && !Array.isArray(clean)
      ? (clean as Record<string, unknown>).outOfScopeFindings
      : undefined;
  const findings = readOutOfScopeFindings(listed);
  const structured =
    listed !== undefined && "findings" in findings
      ? {
          ...(clean as Record<string, unknown>),
          outOfScopeFindings: findings.findings.map(withinFindingBounds),
        }
      : clean;
  return { structured };
}

/**
 * The rule the answer breaks, as the runner would find it, or null when the runner would read it:
 * not JSON, then the answer schema, then the runner's own rules for the pairs the labels name.
 */
export function visualAnswerProblem(
  finalText: string,
  options: {
    secrets: readonly string[];
    schema: OutputSchema;
    images: readonly Pick<TaskImage, "label">[];
  },
): string | null {
  const cleaned = cleanVisualAnswer(finalText, options.secrets);
  if ("problem" in cleaned) return cleaned.problem;
  const schemaProblem = outputProblem(options.schema, cleaned.structured);
  if (schemaProblem) return schemaProblem;
  const pairs = visualPairsFromLabels(options.images.map((i) => i.label));
  if (pairs.length === 0) return null;
  const read = readVisualAnswer(cleaned.structured, pairs);
  return "problem" in read ? read.problem : null;
}

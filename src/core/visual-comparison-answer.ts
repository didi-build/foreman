// The visual comparison's answer (D-242): its bounds, its types and the runner's own rules for
// reading it, and the labels of the images the run is given. One place, read by the runner when a
// `qa:visual` run ends (./visual-comparison.ts) and by the Messages API image, which checks the
// answer the same way before the run ends and sends one that breaks a rule back to the model once
// (D-524, src/agent-images/claude-api/visual-comparison-answer.ts). So the image and the runner cannot
// disagree about what a usable answer is. Plain logic with no store, network or clock, so the image
// can carry this file alone.
import {
  OUT_OF_SCOPE_FINDINGS,
  readOutOfScopeFindings,
  type OutOfScopeFinding,
} from "./out-of-scope-findings.ts";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The names of one compared component variant. */
export interface VisualPairName {
  component: string;
  variant: string;
}

/** Bounds on the answer's text, checked when the answer is read. */
export const VISUAL_LIMITS = {
  findingsPerComponent: 10,
  whatChars: 1000,
  specLineChars: 500,
  specSectionChars: 6000,
} as const;

// ---- The answer ----------------------------------------------------------------------------------

export type ComponentResult = "match" | "differs" | "cannot_tell";

export interface VisualFinding {
  /** What differs, or what could not be told. */
  what: string;
  /** The spec line it breaks, quoted; empty when none applies. */
  specLine: string;
}

export interface ComponentAnswer {
  component: string;
  variant: string;
  result: ComponentResult;
  findings: VisualFinding[];
}

export interface VisualAnswer {
  components: ComponentAnswer[];
  outOfScopeFindings: OutOfScopeFinding[];
}

export type VisualOutcome = "match" | "differs" | "cannot_tell";

const RESULTS: readonly string[] = ["match", "differs", "cannot_tell"];

/**
 * Reads an answer that already fits the bot file's schema, by the runner's own rules: exactly one
 * entry for each planned pair and no other; `match` lists no findings; `differs` and
 * `cannot_tell` list 1 to 10, each `what` trimmed to 1 to 1,000 characters and `specLine` at most
 * 500; the out-of-scope findings as every role's (D-244). Problems name the field, never a value.
 */
export function readVisualAnswer(
  value: unknown,
  pairs: readonly VisualPairName[],
): { answer: VisualAnswer } | { problem: string } {
  if (!isObject(value) || !Array.isArray(value.components)) {
    return { problem: "the answer has no components list" };
  }
  const expected = new Map(pairs.map((p, i) => [`${p.component}\n${p.variant}`, i]));
  const seen = new Set<string>();
  const components: ComponentAnswer[] = [];
  for (const [i, raw] of value.components.entries()) {
    const at = `components[${i}]`;
    if (
      !isObject(raw) ||
      typeof raw.component !== "string" ||
      typeof raw.variant !== "string"
    ) {
      return { problem: `${at} names no component and variant` };
    }
    const key = `${raw.component}\n${raw.variant}`;
    if (!expected.has(key))
      return { problem: `${at} names a pair that was not compared` };
    if (seen.has(key)) return { problem: `${at} repeats a pair` };
    seen.add(key);
    if (typeof raw.result !== "string" || !RESULTS.includes(raw.result)) {
      return { problem: `${at}.result must be match, differs or cannot_tell` };
    }
    const result = raw.result as ComponentResult;
    if (!Array.isArray(raw.findings))
      return { problem: `${at}.findings must be a list` };
    if (result === "match" && raw.findings.length > 0) {
      return { problem: `${at}: a match must have no findings` };
    }
    if (
      result !== "match" &&
      (raw.findings.length < 1 ||
        raw.findings.length > VISUAL_LIMITS.findingsPerComponent)
    ) {
      return {
        problem: `${at}: ${result} needs 1 to ${VISUAL_LIMITS.findingsPerComponent} findings`,
      };
    }
    const findings: VisualFinding[] = [];
    for (const [j, f] of raw.findings.entries()) {
      if (
        !isObject(f) ||
        typeof f.what !== "string" ||
        typeof f.specLine !== "string"
      ) {
        return { problem: `${at}.findings[${j}] needs what and specLine` };
      }
      const what = f.what.trim();
      const specLine = f.specLine.trim();
      if (what === "" || what.length > VISUAL_LIMITS.whatChars) {
        return {
          problem: `${at}.findings[${j}].what must be 1 to ${VISUAL_LIMITS.whatChars} characters`,
        };
      }
      if (specLine.length > VISUAL_LIMITS.specLineChars) {
        return {
          problem: `${at}.findings[${j}].specLine must be at most ${VISUAL_LIMITS.specLineChars} characters`,
        };
      }
      findings.push({ what, specLine });
    }
    components.push({
      component: raw.component,
      variant: raw.variant,
      result,
      findings,
    });
  }
  if (seen.size !== expected.size)
    return { problem: "the answer leaves out a compared pair" };
  const extra = readOutOfScopeFindings(value[OUT_OF_SCOPE_FINDINGS]);
  if ("problem" in extra) return { problem: extra.problem };
  // In the plan's order, so the record does not depend on the model's order.
  components.sort(
    (p, q) =>
      (expected.get(`${p.component}\n${p.variant}`) as number) -
      (expected.get(`${q.component}\n${q.variant}`) as number),
  );
  return { answer: { components, outOfScopeFindings: extra.findings } };
}

/** `match` only when every component matches; any `differs` is `differs`; else `cannot_tell`. */
export function visualOutcome(answer: Pick<VisualAnswer, "components">): VisualOutcome {
  const results = answer.components.map((c) => c.result);
  if (results.length > 0 && results.every((r) => r === "match")) return "match";
  return results.includes("differs") ? "differs" : "cannot_tell";
}

// ---- The images' labels --------------------------------------------------------------------------

const where = (pair: VisualPairName): string =>
  `component ${pair.component}, variant ${pair.variant}`;

/**
 * The labels of one pair's two images, numbered from `first`: the approved option, then the built
 * component at the head commit. The runner's own text (./visual-comparison.ts `visualTaskInput`).
 */
export function visualImageLabels(
  first: number,
  pair: VisualPairName,
): [approved: string, built: string] {
  return [
    `Image ${first}: the approved option, ${where(pair)}`,
    `Image ${first + 1}: the built component at the head commit, ${where(pair)}`,
  ];
}

// A component name is lowercase letters, digits and hyphens, and a variant has no comma
// (./screenshot-manifest.ts), so the label reads back to exactly one pair.
const APPROVED_LABEL =
  /^Image [0-9]+: the approved option, component ([a-z0-9][a-z0-9-]*), variant (.+)$/;

/**
 * The compared pairs, in order, read back from the labels `visualImageLabels` wrote: one per image
 * of an approved option. A label of any other form names no pair.
 */
export function visualPairsFromLabels(labels: readonly string[]): VisualPairName[] {
  const pairs: VisualPairName[] = [];
  for (const label of labels) {
    const match = APPROVED_LABEL.exec(label);
    if (match)
      pairs.push({ component: match[1] as string, variant: match[2] as string });
  }
  return pairs;
}

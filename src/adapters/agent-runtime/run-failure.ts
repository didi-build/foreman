// Why an agent run that started did not succeed, kept beside its fixed reason code (D-385), so a
// failed run in Windmill's run list names its cause instead of only `fail`. Until D-385 the agent's
// error was dropped whole, and the rehearsal's first Triage runs failed with 0 turns and no way
// to tell why.
//
// Kept, as D-384 keeps for a start that threw: the model provider's HTTP status and error type
// when it answered (its `type`, such as `authentication_error`, never its message), and the
// agent's error sentence only when it is one of the agent images' own fixed sentences below,
// which name a step, a status, a setting or a limit and never a value. A sentence whose fixed
// start is followed by words from the model keeps its fixed start only. QA's unusable verdict
// keeps the rule its check named, which is one of the check's fixed sentences (D-517). Any other
// error text, the model's or a tool's words, or a message a library made, is not kept. Nothing
// here logs, and nothing is stored: the runner's result shows it (flows/lib/runs.ts).
//
// A Designer run of the OpenCode image that did not succeed ends its error with one fixed
// sentence that says where its work is (D-538, opencode/save-work.ts `SAVED_WORK`): saved at a
// commit (exactly 40 lowercase hex), nothing changed, or not saved. When a kept error ends with
// exactly one of them after `; `, it is kept whole: the part before it goes through the rules
// above unchanged, so a fixed start followed by the model's words keeps its fixed start only, and
// the sentence is put back after what is kept. A part before it that keeps nothing keeps nothing
// of the whole, and anything else after a fixed sentence is still dropped.
//
// A run that left no readable result has no error sentence; the Kubernetes runtime gives its
// pod's end reason and exit code instead (D-415, kubernetes/pod-end.ts).
import { VERDICT_PROBLEM_SENTENCES } from "../../agent-images/claude-api/verdict.ts";
import { CEILING_MESSAGE, REJECTED_CEILING_MESSAGE } from "../../egress-proxy/proxy.ts";

/** A failed run's cause, as far as it can be kept (D-385). Every field may be missing. */
export interface RunFailure {
  /** The model provider's HTTP status, when the run ended on its answer. */
  providerStatus?: number;
  /** The provider's error type, such as `authentication_error`. */
  providerType?: string;
  /** The agent's error, only when it is one of the images' fixed sentences. */
  error?: string;
  /**
   * Only with `bad_output` and no result line: the pod's end reason, one word from the Kubernetes
   * runtime's fixed list, or `other` (D-415, kubernetes/pod-end.ts `POD_END_REASONS`).
   */
  podReason?: string;
  /** Only with `bad_output` and no result line: the main container's exit code (D-415). */
  exitCode?: number;
}

/**
 * The agent images' fixed error sentences, whole (src/agent-images/claude-api/loop.ts, image.ts
 * and discussion.ts, claude-code/parse.ts and image.ts, opencode/result.ts and image.ts, the
 * shared settings reader in src/service-kit/config.ts, and the egress proxy's ceilings). The
 * OpenCode image's Designer run may add one `SAVED_WORK_ENDING` after any of them (D-538).
 */
export const FIXED_RUN_ERRORS: readonly RegExp[] = [
  /^the run reached its (turn|dollar) limit$/,
  /^the model endpoint could not be reached$/,
  /^the model provider answered \d{3}$/,
  /^the model's reply reached the output token limit$/,
  /^the model declined the request$/,
  /^the model stopped for an unknown reason$/,
  /^the answer is not JSON$/,
  /^the state API could not be reached to record the verdict$/,
  /^the state API refused the verdict with status \d{3}$/,
  /^a visual comparison task needs its answer schema$/,
  // A Council discussion's (ADR 0119 slice 6).
  /^a discussion task needs its discussion and its answer schema$/,
  /^a view call gave no view$/,
  /^the discussion refused more pull-ins than its record holds$/,
  /^the run failed( before (Claude Code|OpenCode) started)?$/,
  /^Claude Code exited with (a signal|code \d{1,3}) and printed no result$/,
  /^Claude Code ended with [a-z_]{1,40}$/,
  /^the run reached its (dollar cap|turn limit); OpenCode was stopped$/,
  /^OpenCode was stopped before it finished$/,
  /^OpenCode exited with (a signal|code \d{1,3})( before any model step)?$/,
  /^OpenCode printed no model step$/,
  /^the run's egress proxy did not become ready$/,
  /^the repository could not be checked out: (git (safe-directory|init|config|remote|ls-remote|fetch|checkout) failed|not a repository name|not a run branch)$/,
  // The settings reader names each setting and its fixed problem, never the value it read.
  /^Invalid configuration: [A-Z][A-Z0-9_]{1,63} [a-z][a-z0-9 ,.()/'-]{0,119}(; [A-Z][A-Z0-9_]{1,63} [a-z][a-z0-9 ,.()/'-]{0,119}){0,9}$/,
  new RegExp(`^${CEILING_MESSAGE.replace(/[.]/g, "\\.")}$`),
  new RegExp(`^${REJECTED_CEILING_MESSAGE.replace(/[.]/g, "\\.")}$`),
];

/** The start of the QA image's error for a verdict its check refused (claude-api/image.ts). */
export const UNUSABLE_VERDICT = "the verdict is unusable";

/**
 * Fixed starts followed by `: ` and words from the model or the state API's check, which are not
 * kept (opencode/finish.ts `FINISH_FAILURES`), and the QA image's unusable verdict, whose rule is
 * kept only when it is one of the verdict check's own fixed sentences (D-517).
 */
export const FIXED_RUN_ERROR_STARTS: readonly string[] = [
  UNUSABLE_VERDICT,
  "the final message has no usable report",
  "the run's pull request was not opened",
  "the docs note was not recorded",
];

/**
 * Where a failed Designer run's work is, the one sentence the OpenCode image may end a kept error
 * with (D-538, opencode/save-work.ts `SAVED_WORK`), after `; ` and at the very end.
 */
export const SAVED_WORK_ENDING =
  /; (the run's work is saved at commit [0-9a-f]{40}|the run changed nothing|the run's work could not be saved)$/;

const PROVIDER_TYPE = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * The agent's error when it is one of the fixed sentences, or its fixed start; else nothing. A
 * kept error keeps the saved-work sentence it ends with (D-538).
 */
export function fixedRunError(errorText: string): string | undefined {
  const text = errorText.trim();
  const ending = SAVED_WORK_ENDING.exec(text);
  if (ending === null) return fixedPart(text);
  const kept = fixedPart(text.slice(0, ending.index));
  return kept === undefined ? undefined : `${kept}${ending[0]}`;
}

/** One of the fixed sentences, or its fixed start; else nothing. */
function fixedPart(text: string): string | undefined {
  if (FIXED_RUN_ERRORS.some((pattern) => pattern.test(text))) return text;
  // D-517: which rule QA's verdict broke, a sentence of the image's verdict check, named whole.
  if (
    VERDICT_PROBLEM_SENTENCES.some(
      (problem) => text === `${UNUSABLE_VERDICT}: ${problem}`,
    )
  ) {
    return text;
  }
  return FIXED_RUN_ERROR_STARTS.find(
    (start) => text === start || text.startsWith(`${start}: `),
  );
}

/** What a failed run's result keeps of its cause (D-385). */
export function runFailure(
  errorText: string,
  provider: { status: number | null; type: string } | null,
): RunFailure {
  const failure: RunFailure = {};
  if (
    provider?.status != null &&
    Number.isInteger(provider.status) &&
    provider.status >= 100 &&
    provider.status <= 599
  ) {
    failure.providerStatus = provider.status;
  }
  if (provider && PROVIDER_TYPE.test(provider.type))
    failure.providerType = provider.type;
  const error = fixedRunError(errorText);
  if (error !== undefined) failure.error = error;
  return failure;
}

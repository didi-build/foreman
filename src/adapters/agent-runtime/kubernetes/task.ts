// What the runner hands an agent image besides its settings (ADR 0106, ADR 0107): the run's task
// file. It is the per-run text (the role's instructions from the bot file and the run's input)
// and the few role facts that are not limits, models or addresses. The runner builds it, writes
// it into a per-run Secret mounted read-only into the agent pod only, and deletes it with the run.
// The image reads it from FOREMAN_TASK_FILE (src/agent-images/shared/task.ts).
//
// It is a file, not an environment variable, because one Linux variable is capped at 128 KiB and
// QA's input (the diff and its context) can be larger. A Secret, not a ConfigMap, because the
// runner's Role can already create and delete Secrets by name (ADR 0106 section 1), so its rights
// do not grow, and the input may hold private repository text.
import { DISCUSSION_CHAIR, MAX_PULL_INS } from "../../../core/discussion-record.ts";
import { isOptionFolder } from "../../../core/option-folders.ts";
import { PERSONAS, isPersonaId, type PersonaId } from "../../../core/personas.ts";
import { isCanonicalHost } from "../../../core/site-requests.ts";
import type { AgentRole } from "../runtime.ts";

/** Version 1 of the task file. */
export interface AgentTaskFile {
  foremanTask: 1;
  /** The role's instructions, from the bot file. Stable across runs: the cached prefix. */
  instructions: string;
  /** This run's input. Treated as data, never as instructions. */
  input: string;
  /** Developer and Designer: the Claude Code tools the run may use, from the bot file. */
  allowedTools?: string[];
  /**
   * The read-only context tools the run may call, from the bot file's `context_tools` (ADR 0119
   * slice 3c, D-459): QA's review, Triage, the Developer and the Designer. Never on a Council
   * task, a QA task with images or a close run.
   */
  contextTools?: ContextToolName[];
  /**
   * The trusted documentation hosts the run's `read_docs_page` tool may read, each a canonical
   * host name (ADR 0119 slice 4, D-460): only for a role whose bot file declares `docs_lookup`,
   * from the one trusted list (D-474). Never on a Council task, a QA task with images or a close
   * run. The image serves the tool only when this is given, through FOREMAN_LOOKUP_URL.
   */
  docsLookupHosts?: string[];
  /**
   * QA's review (`qa:review`) only: the run has a browser pod with the pull request's own build
   * (ADR 0119 slice 5c, D-476), which the image's browser tools reach at FOREMAN_BROWSER_URL. Set
   * exactly when the run's spec has `browser`, for a bot file that declares it and a head whose
   * site passed the runner's check. The site itself is never in the task file: it goes to the
   * browser pod alone, in the run's site Secret.
   */
  browser?: true;
  /**
   * QA: the node the verdict is for. Developer and Designer: the node the run works on, which
   * the OpenCode image's wrapper names when it posts the run's docs note (N-44, D-235).
   */
  nodeId?: string;
  /**
   * Developer and Designer: the branch the run pushes to (`runBranch` in src/core/task-input.ts).
   * The OpenCode image's wrapper opens or reuses the pull request for it (N-44, D-235).
   */
  branch?: string;
  /** QA: the runner's evidence ids the verdict may cite (ADR 0107). */
  evidenceIds?: string[];
  /**
   * Designer only, once Didi approved an option: the approved option's folder
   * (`design/<area>/<feature>/options/<name>`), from the runner's record of the approval. The
   * OpenCode image's wrapper removes the other option folders beside it before the pull request
   * (D-515, src/agent-images/opencode/unpicked-options.ts). An image that does not know the field
   * ignores it.
   */
  approvedOptionFolder?: string;
  /**
   * Designer only, with `approvedOptionFolder`: the commit Didi's approval captured the option
   * at, from the runner's record (src/core/visual-comparison.ts). The OpenCode image's wrapper
   * puts the folder back as it was at that commit before the pull request (D-523,
   * src/agent-images/opencode/approved-option.ts). An image that does not know the field ignores
   * it.
   */
  approvedOptionCommit?: string;
  /**
   * Designer only: set when the run starts with the item in a spec step (Writing spec, from the
   * contracts). The OpenCode image's wrapper then saves only the run's work under design/, since a
   * spec pull request changes only files there (D-535, src/agent-images/opencode/save-work.ts). An
   * image that does not know the field ignores it.
   */
  specStep?: true;
  /**
   * Council and Triage, and QA's visual comparison: the JSON schema of the structured result,
   * from the bot file.
   */
  outputSchema?: Record<string, unknown>;
  /**
   * QA's visual comparison (D-242): the image pairs the runner made, in order, each with the
   * runner's own label. A QA task with images carries the answer schema and no evidence ids,
   * and its image posts nothing: the runner records the answer. The Council's call on a visual
   * approval (D-270): the option screenshots, one per option, each with the runner's own label.
   */
  images?: TaskImage[];
  /**
   * Developer and Designer only: `close_pull_request` for the close-only run of a cancelled item's
   * pull request (D-318). The wrapper then starts no model: its input names the one pull request
   * and the fixed comment (src/core/pr-close.ts), and its branch is the item's branch.
   */
  mode?: TaskMode;
  /**
   * A Council task only (`council` and `council:visual`): the run is one discussion that Product
   * chairs (ADR 0119 slice 6, D-483). Each persona of the cast gives one view, in this order, and
   * then the chair answers in the task's output schema. Without it the run is one answer, as
   * before. The runner sets it on every Council task since slice 6e (flows/lib/tasks.ts).
   */
  discussion?: TaskDiscussion;
}

/** A Council discussion's chair, cast and pull-in limit (D-483, D-484). */
export interface TaskDiscussion {
  /** Always `product` (D-462). */
  chair: PersonaId;
  /** Distinct personas other than the chair, in the order they speak. Empty: the chair alone. */
  cast: PersonaId[];
  /** How many personas the discussion may pull in: a whole number from 0 to `MAX_PULL_INS`. */
  maxPullIns: number;
}

/** The one mode a task may name. Without it a builder's run is its model's work. */
export const CLOSE_MODE = "close_pull_request";
export type TaskMode = typeof CLOSE_MODE;

/**
 * The read-only context tools a run may be given (ADR 0119 slice 3c, D-459). Each reads the run's
 * own project through the state API with the run's token. Their definitions and their client are
 * in src/agent-images/shared/context-tools.ts; this list is the one the task file and the bot
 * files are checked against.
 */
export const CONTEXT_TOOL_NAMES = [
  "search_decisions",
  "find_similar_items",
  "read_item_history",
] as const;
export type ContextToolName = (typeof CONTEXT_TOOL_NAMES)[number];

export const isContextToolName = (value: unknown): value is ContextToolName =>
  (CONTEXT_TOOL_NAMES as readonly unknown[]).includes(value);

/** The most hosts a task's docs lookup may list. */
export const MAX_DOCS_LOOKUP_HOSTS = 50;

/** The roles whose task may carry images: QA's visual comparison and the Council's visual call. */
const IMAGE_ROLES: readonly AgentRole[] = ["qa", "council"];

/** One PNG for a visual comparison or visual call run, base64 encoded. */
export interface TaskImage {
  label: string;
  mediaType: "image/png";
  data: string;
}

/** At most 20 pairs: an approved crop and a built crop each. */
export const MAX_TASK_IMAGES = 40;
const LABEL = /^[A-Za-z0-9 ,.:()_-]{1,200}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Where the agent pod finds its task file. */
export const TASK_MOUNT_PATH = "/task";
export const TASK_FILE_KEY = "task.json";
export const TASK_FILE_PATH = `${TASK_MOUNT_PATH}/${TASK_FILE_KEY}`;

/** A Secret holds at most 1 MiB; keep room for its metadata. */
export const MAX_TASK_BYTES = 900 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A full commit id, as git prints it. */
const COMMIT_ID = /^[0-9a-f]{40}$/;
/** One allowed tool: a name, optionally with a pattern, for example `Bash(git *)` (D-196). */
export const TOOL = /^[A-Za-z][A-Za-z0-9_]*(?:\([^()\n]{1,200}\))?$/;
/**
 * A branch name the wrapper may use in a GitHub API path: plain segments of letters, digits,
 * `.`, `_` and `-` joined by `/`, none starting with `.` or `-`, so never `..` or an option.
 */
export const BRANCH =
  /^(?=.{1,200}$)[A-Za-z0-9_][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Checks a task for its role before anything is created. Errors name the field, never its value.
 * Returns the file's exact text.
 */
export function taskFileJson(role: AgentRole, task: AgentTaskFile): string {
  if (task.foremanTask !== 1) throw new Error("the task file must be version 1");
  if (typeof task.instructions !== "string" || task.instructions.trim() === "") {
    throw new Error("the task needs its instructions");
  }
  if (typeof task.input !== "string" || task.input.trim() === "") {
    throw new Error("the task needs its input");
  }
  const usesClaudeCode = role === "developer" || role === "designer";
  if (usesClaudeCode) {
    const tools = task.allowedTools ?? [];
    if (tools.length === 0 || !tools.every((t) => TOOL.test(t))) {
      throw new Error(`a ${role} task needs its allowed tools`);
    }
    if (!UUID.test(task.nodeId ?? ""))
      throw new Error(`a ${role} task needs its node id`);
    if (!BRANCH.test(task.branch ?? "") || (task.branch ?? "").endsWith(".lock")) {
      throw new Error(`a ${role} task needs its branch`);
    }
    if (task.mode !== undefined && task.mode !== CLOSE_MODE) {
      throw new Error(`a ${role} task's mode must be ${CLOSE_MODE}`);
    }
  } else {
    if (task.allowedTools !== undefined) {
      throw new Error(`a ${role} run has no Claude Code tools`);
    }
    if (task.branch !== undefined) throw new Error(`a ${role} task has no branch`);
    if (task.mode !== undefined) throw new Error(`a ${role} task has no mode`);
  }
  if (task.approvedOptionFolder !== undefined) {
    if (role !== "designer")
      throw new Error("only a designer task names the approved option");
    if (!isOptionFolder(task.approvedOptionFolder)) {
      throw new Error(
        "a designer task's approved option must be a design option folder",
      );
    }
  }
  if (task.approvedOptionCommit !== undefined) {
    if (task.approvedOptionFolder === undefined) {
      throw new Error(
        "a task's approved option commit needs the approved option's folder",
      );
    }
    if (!COMMIT_ID.test(task.approvedOptionCommit)) {
      throw new Error(
        "a designer task's approved option commit must be a full commit id",
      );
    }
  }
  if (task.specStep !== undefined) {
    if (role !== "designer")
      throw new Error("only a designer task names the spec step");
    if (task.specStep !== true)
      throw new Error("a designer task's spec step must be true");
    if (task.mode !== undefined) throw new Error("a close run has no spec step");
  }
  if (role === "qa") {
    if (!UUID.test(task.nodeId ?? "")) throw new Error("a QA task needs its node id");
    const ids = task.evidenceIds ?? [];
    if (ids.length > 50 || !ids.every((id) => UUID.test(id))) {
      throw new Error("a QA task's evidence ids must be at most 50 UUIDs");
    }
  } else if (task.evidenceIds !== undefined) {
    throw new Error("only a QA task carries evidence ids");
  }
  const visual = task.images !== undefined;
  if (visual) {
    const images = task.images ?? [];
    if (!IMAGE_ROLES.includes(role))
      throw new Error("only a QA or Council task carries images");
    if (
      !Array.isArray(images) ||
      images.length === 0 ||
      images.length > MAX_TASK_IMAGES
    ) {
      throw new Error(`a ${role} task's images must be 1 to ${MAX_TASK_IMAGES}`);
    }
    for (const image of images) {
      if (
        !isObject(image) ||
        Object.keys(image).length !== 3 ||
        typeof image.label !== "string" ||
        !LABEL.test(image.label) ||
        image.mediaType !== "image/png" ||
        typeof image.data !== "string" ||
        !BASE64.test(image.data)
      ) {
        throw new Error(
          `each of a ${role} task's images needs a label, image/png and base64 data`,
        );
      }
    }
    if ((task.evidenceIds ?? []).length > 0) {
      throw new Error("a QA task with images cites no evidence ids");
    }
  }
  if (task.contextTools !== undefined) {
    // The Council, QA's visual comparison and a close run read no project records (ADR 0119).
    if (role === "council") throw new Error("a council run has no context tools");
    if (visual) throw new Error(`a ${role} task with images has no context tools`);
    if (task.mode === CLOSE_MODE) throw new Error("a close run has no context tools");
    const tools: unknown = task.contextTools;
    if (!Array.isArray(tools) || tools.length === 0) {
      throw new Error(`a ${role} task's context tools must be a non-empty list`);
    }
    if (!tools.every(isContextToolName)) {
      throw new Error(`a ${role} task's context tools must be known tools`);
    }
    if (new Set(tools).size !== tools.length) {
      throw new Error(`a ${role} task lists a context tool twice`);
    }
  }
  if (task.docsLookupHosts !== undefined) {
    // The Council, QA's visual comparison and a close run read no documentation (ADR 0119).
    if (role === "council") throw new Error("a council run has no docs lookup");
    if (visual) throw new Error(`a ${role} task with images has no docs lookup`);
    if (task.mode === CLOSE_MODE) throw new Error("a close run has no docs lookup");
    const hosts: unknown = task.docsLookupHosts;
    if (
      !Array.isArray(hosts) ||
      hosts.length === 0 ||
      hosts.length > MAX_DOCS_LOOKUP_HOSTS
    ) {
      throw new Error(
        `a ${role} task's docs lookup hosts must be a list of 1 to ${MAX_DOCS_LOOKUP_HOSTS} hosts`,
      );
    }
    if (!hosts.every(isCanonicalHost)) {
      throw new Error(
        `a ${role} task's docs lookup hosts must be canonical host names`,
      );
    }
    if (new Set(hosts).size !== hosts.length) {
      throw new Error(`a ${role} task lists a docs lookup host twice`);
    }
  }
  if (task.browser !== undefined) {
    // QA's review alone has a browser (ADR 0119 slice 5c): never QA's visual comparison, the
    // Council, Triage, the Developer or the Designer.
    if (role !== "qa" || visual) {
      throw new Error("only QA's review (qa:review) has a browser");
    }
    if (task.browser !== true)
      throw new Error("a task's browser must be true when given");
  }
  if (task.discussion !== undefined) {
    if (role !== "council") throw new Error("only a Council task has a discussion");
    checkDiscussion(task.discussion);
  }
  const structured = role === "council" || role === "triage" || visual;
  if (structured && !isObject(task.outputSchema)) {
    throw new Error(`a ${role} task needs its output schema`);
  }
  if (!structured && task.outputSchema !== undefined) {
    throw new Error(`a ${role} task has no output schema`);
  }
  const json = JSON.stringify(task);
  if (Buffer.byteLength(json, "utf8") > MAX_TASK_BYTES) {
    throw new Error("the task file is too large");
  }
  return json;
}

/** A Council task's discussion (D-483, D-484). Errors name the part, never a value. */
function checkDiscussion(discussion: unknown): void {
  if (
    !isObject(discussion) ||
    Object.keys(discussion).length !== 3 ||
    !("chair" in discussion && "cast" in discussion && "maxPullIns" in discussion)
  ) {
    throw new Error(
      "a council task's discussion must have its chair, cast and maxPullIns only",
    );
  }
  if (discussion.chair !== DISCUSSION_CHAIR) {
    throw new Error(`a council task's discussion chair must be ${DISCUSSION_CHAIR}`);
  }
  const cast: unknown = discussion.cast;
  if (!Array.isArray(cast) || cast.length > PERSONAS.length - 1) {
    throw new Error(
      `a council task's discussion cast must be a list of at most ${PERSONAS.length - 1} personas`,
    );
  }
  if (!cast.every((persona) => isPersonaId(persona) && persona !== DISCUSSION_CHAIR)) {
    throw new Error(
      "a council task's discussion cast must be personas other than the chair",
    );
  }
  if (new Set(cast).size !== cast.length) {
    throw new Error("a council task's discussion cast lists a persona twice");
  }
  const max = discussion.maxPullIns;
  if (
    typeof max !== "number" ||
    !Number.isInteger(max) ||
    max < 0 ||
    max > MAX_PULL_INS
  ) {
    throw new Error(
      `a council task's discussion maxPullIns must be a whole number from 0 to ${MAX_PULL_INS}`,
    );
  }
}

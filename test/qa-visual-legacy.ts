// Test support for the visual-run code that ADR 0120 slice 6 removes (D-550). Slice 5b took
// `qa:visual` out of the contracts: its task type, QA's instructions for it and its answer schema.
// The code that plans, starts and records a visual run is still in the tree, unreachable, so its
// tests run with the removed parts from ./fixtures/qa-visual-legacy.yaml and with task types that
// still allow `qa:visual`. Only the tests and the visual model spike (spikes/visual-model-test)
// read either. Delete both with that code.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { outputSchemaProblems, type OutputSchema } from "../src/core/output-schema.ts";
import { TEST_TASK_TYPES } from "../src/core/routing-testing.ts";
import type { TaskTypes } from "../src/core/task-types.ts";

const LEGACY_FILE = fileURLToPath(
  new URL("./fixtures/qa-visual-legacy.yaml", import.meta.url),
);

const legacy = parse(readFileSync(LEGACY_FILE, "utf8")) as {
  output_schemas: { visual: OutputSchema };
  task_instructions: { "qa:visual": string };
};

/** QA's answer schema for a visual run, as contracts/bots/qa.yaml gave it before D-550. */
export const LEGACY_QA_VISUAL_SCHEMA: OutputSchema = legacy.output_schemas.visual;
const problems = outputSchemaProblems(LEGACY_QA_VISUAL_SCHEMA, "output_schemas.visual");
if (problems.length > 0) throw new Error(problems.join("; "));

/** QA's task instructions for `qa:visual`, as contracts/bots/qa.yaml gave them before D-550. */
export const LEGACY_QA_VISUAL_INSTRUCTIONS: string =
  legacy.task_instructions["qa:visual"];

/** The test task types with `qa:visual` still allowed for QA, as before D-550. */
export const LEGACY_VISUAL_TASK_TYPES: TaskTypes = {
  ...TEST_TASK_TYPES,
  meanings: {
    ...TEST_TASK_TYPES.meanings,
    "qa:visual":
      "QA's visual comparison of a design item's components with the approved option (D-242).",
  },
  roles: {
    ...TEST_TASK_TYPES.roles,
    qa: { allowed: ["qa:review", "qa:visual"], default: "qa:review" },
  },
};

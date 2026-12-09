// Seam: unit, repo guard (ADR 0114 section 1, ADR 0105). contracts/task-types.yaml and each bot
// file's task_types (contracts/bots/) load through the contracts-file adapter and pass the core's
// check, and the core tests' copy of them (TEST_TASK_TYPES) matches the files.
import { describe, expect, it } from "vitest";

import {
  botTaskTypes,
  readBotFiles,
} from "../src/adapters/contracts-file/bot-files.ts";
import { loadTaskTypesFile } from "../src/adapters/contracts-file/load.ts";
import { TEST_TASK_TYPES } from "../src/core/routing-testing.ts";
import { validateTaskTypes } from "../src/core/task-types.ts";

describe("contracts/task-types.yaml and the bot files' task types (unit: repo guard, ADR 0114 section 1)", () => {
  it("is valid and equals the copy the core tests use", () => {
    const { taskTypes, problems } = validateTaskTypes(
      TEST_TASK_TYPES.version,
      loadTaskTypesFile(),
      botTaskTypes(readBotFiles()),
    );
    expect(problems).toEqual([]);
    expect(taskTypes).toEqual(TEST_TASK_TYPES);
  });

  it("names the six task types of ADR 0114 section 1, the Council's visual call (D-270) and the builders' close runs (D-318), and no longer QA's visual comparison (D-550)", () => {
    expect(Object.keys(TEST_TASK_TYPES.meanings).sort()).toEqual([
      "council",
      "council:visual",
      "designer",
      "designer:close",
      "developer:close",
      "developer:code",
      "developer:infra",
      "qa:review",
      "triage",
    ]);
  });

  it("takes qa:visual out of the task types and QA's bot file: its task type, instructions and answer schema (ADR 0120, D-550)", () => {
    const file = loadTaskTypesFile() as { task_types: Record<string, unknown> };
    expect(Object.keys(file.task_types)).not.toContain("qa:visual");
    const qa = readBotFiles().qa;
    expect(botTaskTypes(readBotFiles()).qa).toMatchObject({ allowed: ["qa:review"] });
    expect(qa.outputSchemas).toBeUndefined();
    expect(qa.taskInstructions).toBeUndefined();
    expect(Object.keys(qa.taskPersonas ?? {})).toEqual(["qa:review"]);
  });
});

// Seam: unit, plain functions (D-554, ADR 0117 amendment of 2026-12-12). The rule that no pull
// request changes both a holdout case and what the weekly set reads: the case set a file names,
// the cases a pull request touches, and the problems for synthetic lists of changed paths.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  caseSetOf,
  changedCaseIds,
  holdoutSeparationProblems,
  SET_READS,
} from "../scripts/lib/holdout-separation.mjs";

const HOLDOUT = new Set(["qa-sealed"]);

describe("the holdout separation rule (unit: D-554)", () => {
  it("reads the set a case file names, and none from a file before D-554", () => {
    expect(caseSetOf("id: x\nversion: 1\nset: holdout\nrole: qa\n")).toBe("holdout");
    expect(caseSetOf("id: x\nset: open\n")).toBe("open");
    expect(caseSetOf("id: x\nversion: 1\n")).toBeNull();
    // Only the top-level field counts, not a line inside a quoted text.
    expect(caseSetOf("note: >-\n  set: holdout\n")).toBeNull();
  });

  it("lists each case a pull request touches once", () => {
    expect(
      changedCaseIds([
        "eval/cases/qa-sealed/case.yaml",
        "eval/cases/qa-sealed/tree/src/a.ts",
        "eval/cases/qa-open/case.yaml",
        "src/eval/cases.ts",
      ]),
    ).toEqual(["qa-sealed", "qa-open"]);
  });

  it("refuses a holdout case with a bot file, a persona or a check the set reads", () => {
    for (const path of [
      "contracts/bots/qa.yaml",
      "contracts/personas/quality.yaml",
      "src/eval/scoring.ts",
      "src/core/triage.ts",
      "src/agent-images/claude-api/verdict.ts",
    ]) {
      const problems = holdoutSeparationProblems(
        ["eval/cases/qa-sealed/case.yaml", path],
        HOLDOUT,
      );
      expect(problems, path).toHaveLength(1);
      expect(problems[0]).toContain("qa-sealed");
      expect(problems[0]).toContain(path);
    }
  });

  it("takes a holdout case alone, an open case with the instructions, and instructions alone", () => {
    expect(
      holdoutSeparationProblems(["eval/cases/qa-sealed/case.yaml"], HOLDOUT),
    ).toEqual([]);
    expect(
      holdoutSeparationProblems(
        ["eval/cases/qa-open/case.yaml", "contracts/bots/qa.yaml"],
        HOLDOUT,
      ),
    ).toEqual([]);
    expect(holdoutSeparationProblems(["contracts/bots/qa.yaml"], HOLDOUT)).toEqual([]);
    // The case loader and the runner's own plumbing are not what a model is tuned with.
    expect(
      holdoutSeparationProblems(
        [
          "eval/cases/qa-sealed/case.yaml",
          "src/eval/cases.ts",
          "src/core/model-eval.ts",
        ],
        HOLDOUT,
      ),
    ).toEqual([]);
  });

  it("matches a file prefix exactly and a folder prefix by its contents", () => {
    expect(SET_READS).toContain("contracts/task-types.yaml");
    expect(
      holdoutSeparationProblems(
        ["eval/cases/qa-sealed/case.yaml", "contracts/task-types.yaml.bak"],
        HOLDOUT,
      ),
    ).toEqual([]);
  });
});

describe("the holdout separation check on a pull request (integration: git, D-554)", () => {
  const SCRIPT = resolve("scripts/check-holdout-separation.mjs");
  const repos: string[] = [];
  afterEach(() => {
    for (const dir of repos.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
  const write = (cwd: string, path: string, text: string) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  };
  /** A repository whose main has one holdout case and one bot file, on a branch for the PR. */
  function repo(): string {
    const dir = mkdtempSync(join(tmpdir(), "holdout-"));
    repos.push(dir);
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "test@example.invalid");
    git(dir, "config", "user.name", "test");
    write(
      dir,
      "eval/cases/qa-sealed/case.yaml",
      "id: qa-sealed\nversion: 1\nset: holdout\n",
    );
    write(dir, "contracts/bots/qa.yaml", "instructions: one\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(dir, "checkout", "-q", "-b", "pr");
    return dir;
  }
  const run = (cwd: string) =>
    spawnSync(process.execPath, [SCRIPT], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, BASE_REF: "main" },
    });

  it("fails a pull request that moves a holdout case to open and changes a bot file", () => {
    const dir = repo();
    write(
      dir,
      "eval/cases/qa-sealed/case.yaml",
      "id: qa-sealed\nversion: 1\nset: open\n",
    );
    write(dir, "contracts/bots/qa.yaml", "instructions: two\n");
    git(dir, "commit", "-q", "-am", "both");
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("qa-sealed");
    expect(result.stderr).toContain("contracts/bots/qa.yaml");
  });

  it("passes a pull request that changes only the bot file", () => {
    const dir = repo();
    write(dir, "contracts/bots/qa.yaml", "instructions: two\n");
    git(dir, "commit", "-q", "-am", "bot only");
    const result = run(dir);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("0 problem(s)");
  });

  it("refuses to run without the base branch", () => {
    const dir = repo();
    git(dir, "update-ref", "-d", "refs/remotes/origin/main");
    expect(run(dir).status).toBe(1);
  });
});

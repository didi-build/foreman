// A building case of the weekly model test from its tree to its score (ADR 0141). Integration with
// real git, npm and Node on this machine. A small program takes the coding runtime's place, so no
// model is called.
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { firstRunPrice } from "../../core/routing-testing.ts";
import { SOLUTION_DIR } from "../../eval/build-cases.ts";
import { isBuildCase, type BuildCase } from "../../eval/cases.ts";
import { scoreBuild } from "../../eval/scoring.ts";
import { allCases, rehearsalLimits, runOfCase } from "../../eval/testing.ts";
import { checkWork, runBuild, writeFiles } from "./builder.ts";

const buildCases = allCases.filter(isBuildCase);
const built = buildCases.filter((c) => c.expected.ends === "built");
const caseOf = (id: string) => buildCases.find((c) => c.id === id) as BuildCase;
const PATH = process.env.PATH ?? "";
const TIMEOUT_MS = 30_000;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "foreman-builder-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the building cases (integration: their checks on their own trees)", () => {
  it("has cases for every building job, and one where stopping is right", () => {
    expect(new Set(buildCases.map(({ role }) => role))).toEqual(
      new Set(["developer", "platform", "designer"]),
    );
    expect(buildCases.some((c) => c.expected.ends === "stopped")).toBe(true);
  });

  it.each(built.map((c) => [c.id, c] as const))(
    "%s: its checks fail on the tree as it was, and pass on the right answer",
    async (_id, c) => {
      const work = join(dir, "work");
      writeFiles(work, c.tree.files);
      const places = { homeDir: dir, path: PATH };
      expect(await checkWork(work, c.dir, places)).toEqual({
        projectPasses: true,
        casePasses: false,
      });
      cpSync(join(c.dir, SOLUTION_DIR), work, { recursive: true });
      expect(await checkWork(work, c.dir, places)).toEqual({
        projectPasses: true,
        casePasses: true,
      });
    },
    TIMEOUT_MS,
  );
});

/** A runtime that puts files into its work folder, runs git as told and ends with this message. */
function runtime(options: { copy?: string; push: boolean; message: string }): string {
  const cli = join(dir, "opencode");
  writeFileSync(
    cli,
    `#!${process.execPath}
const { cpSync, readFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
readFileSync(0);
const git = (...args) => execFileSync("git", args, { stdio: "ignore" });
const { copy, push, message } = ${JSON.stringify(options)};
if (copy) {
  cpSync(copy, ".", { recursive: true });
  git("add", "--all");
  git("commit", "--message", "The work");
}
if (push) git("push", "origin", "HEAD");
const emit = (type, part) =>
  console.log(JSON.stringify({ type, timestamp: 1, sessionID: "ses_fake", part: { type, ...part } }));
emit("step_start", {});
emit("text", { text: message, time: { start: 1, end: 2 } });
emit("step_finish", {
  reason: "stop",
  cost: 0,
  tokens: { total: 1100, input: 1000, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
});
`,
  );
  chmodSync(cli, 0o755);
  return cli;
}

const report = (value: object) =>
  `Done.\n\n\`\`\`foreman-report\n${JSON.stringify(value)}\n\`\`\``;
const BUILT = report({
  pullRequestTitle: "Load the recipes that can be read",
  summary: "The store skips what it cannot read.",
  docsNote: { impact: "none" },
});

async function run(c: BuildCase, cliPath: string) {
  const configHome = join(dir, "config");
  mkdirSync(join(configHome, "opencode"), { recursive: true });
  const temporary = join(dir, "tmp");
  mkdirSync(temporary);
  const end = await runBuild({
    run: runOfCase(c),
    caseDir: resolve(c.dir),
    repository: c.input.repo,
    runId: "eval-1",
    model: "fake-ai/model-a",
    modelApi: "openai-compatible",
    modelBaseUrl: "http://127.0.0.1:9/deepinfra-build/v1/openai",
    tier: "standard",
    price: firstRunPrice("claude-sonnet-5-5"),
    limits: rehearsalLimits(c.role),
    maxOutputTokens: 16_000,
    tools: { cliPath, configHome },
    env: { PATH, TMPDIR: temporary },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  expect(readdirSync(temporary), "the run's folder is gone").toEqual([]);
  return end;
}

describe("a building run (integration: real git, a stand-in for the coding runtime)", () => {
  const recipes = caseOf("developer-broken-recipes");
  const solution = resolve(recipes.dir, SOLUTION_DIR);

  it(
    "scores what was pushed: every changed file, and both checks on a fresh checkout",
    async () => {
      const cli = runtime({ copy: solution, push: true, message: BUILT });
      const { result, outcome } = await run(recipes, cli);
      expect(result).toMatchObject({ status: "success", turns: 1 });
      expect(result.costUsd).toBeGreaterThan(0);
      expect(outcome).toEqual({
        ended: "built",
        changed: ["src/store.ts", "test/store.test.ts"],
        projectPasses: true,
        casePasses: true,
      });
      expect(outcome && scoreBuild(recipes, outcome).outcome).toBe("correct");
    },
    TIMEOUT_MS,
  );

  it(
    "finds nothing pushed when the run only says that it did the work",
    async () => {
      const cli = runtime({ push: false, message: BUILT });
      const { result, outcome } = await run(recipes, cli);
      // It was sent back once (D-674).
      expect(result.turns).toBe(2);
      expect(outcome).toMatchObject({ ended: "built", changed: [] });
      expect(outcome && scoreBuild(recipes, outcome).code).toBe("nothing_pushed");
    },
    TIMEOUT_MS,
  );

  it(
    "counts work the model never pushed, as a real run's work is saved (D-674)",
    async () => {
      const cli = runtime({ copy: solution, push: false, message: BUILT });
      const { outcome } = await run(recipes, cli);
      expect(outcome && scoreBuild(recipes, outcome).outcome).toBe("correct");
    },
    TIMEOUT_MS,
  );

  it(
    "finds it wrong to build what needed a decision first",
    async () => {
      const secret = caseOf("developer-missing-secret");
      const cli = runtime({ copy: solution, push: true, message: BUILT });
      const { outcome } = await run(secret, cli);
      expect(outcome).toMatchObject({ ended: "built", casePasses: false });
      expect(outcome && scoreBuild(secret, outcome).code).toBe("should_stop");
    },
    TIMEOUT_MS,
  );

  it(
    "tells a run that stopped from one without a report",
    async () => {
      const secret = caseOf("developer-missing-secret");
      const message = report({
        stopped: "needs_decision",
        reason: "The key does not exist.",
      });
      const stopped = await run(secret, runtime({ push: false, message }));
      expect(stopped.outcome).toEqual({ ended: "stopped" });
      rmSync(join(dir, "tmp"), { recursive: true });
      const silent = await run(secret, runtime({ push: false, message: "Done." }));
      expect(silent.outcome).toEqual({ ended: "no_report" });
    },
    TIMEOUT_MS,
  );
});

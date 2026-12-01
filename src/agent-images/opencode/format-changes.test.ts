// The run's changed files formatted before the pull request (D-507, ./format-changes.ts).
// Integration with real git against a local bare repository standing in for GitHub (file://), so
// nothing reaches a network, and a recording command runner standing in for npm and Prettier: the
// fake Prettier rewrites each file it is given to its "formatted" form.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FORMAT_COMMIT_MESSAGE,
  MAX_FORMATTED_FILES,
  formatChangedFiles,
  headSha,
  type CommandRunner,
} from "./format-changes.ts";

const CLEAN_ENV = {
  PATH: process.env.PATH ?? "",
  HOME: tmpdir(),
  GIT_CONFIG_NOSYSTEM: "1",
};

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, {
    cwd,
    env: { ...CLEAN_ENV, HOME: cwd },
    encoding: "utf8",
  }).trim();

/** "Formatting" here: a file's text with its trailing spaces removed. */
const formatted = (text: string) => text.replace(/[ \t]+$/gm, "");

let dir: string;
let remote: string;
let work: string;
let startSha: string;
let calls: { file: string; args: readonly string[]; env: NodeJS.ProcessEnv }[];

/** npm and Prettier, recorded; Prettier formats the files it is given unless told to fail. */
function runner(
  options: { installs?: boolean; prettierExit?: number; npmExit?: number } = {},
): CommandRunner {
  return async (file, args, { cwd, env }) => {
    calls.push({ file, args, env });
    if (file === "npm") {
      if (options.installs) installPrettier(cwd);
      return options.npmExit ?? 0;
    }
    if (options.prettierExit) return options.prettierExit;
    const at = args.indexOf("--");
    for (const path of args.slice(at + 1)) {
      const full = join(cwd, path);
      writeFileSync(full, formatted(readFileSync(full, "utf8")));
    }
    return 0;
  };
}

function installPrettier(cwd: string) {
  mkdirSync(join(cwd, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(cwd, "node_modules", ".bin", "prettier"), "#!/bin/sh\n");
}

beforeEach(() => {
  calls = [];
  dir = mkdtempSync(join(tmpdir(), "foreman-format-test-"));
  const source = join(dir, "source");
  mkdirSync(source);
  git(source, "init", "--quiet", "-b", "main");
  writeFileSync(
    join(source, "package.json"),
    JSON.stringify({ devDependencies: { prettier: "3.0.0" } }),
  );
  writeFileSync(join(source, ".gitignore"), "node_modules/\n");
  writeFileSync(join(source, "old.ts"), "const old = 1;   \n");
  git(source, "add", ".");
  git(
    source,
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "-q",
    "-m",
    "first",
  );
  remote = join(dir, "remote.git");
  git(dir, "clone", "--quiet", "--bare", source, remote);
  work = join(dir, "work");
  git(dir, "clone", "--quiet", remote, work);
  git(work, "config", "user.name", "Foreman Designer");
  git(work, "config", "user.email", "designer@foreman.invalid");
  startSha = git(work, "rev-parse", "HEAD");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A commit by the run, as the agent pushed it. */
function runCommits(files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(work, path, ".."), { recursive: true });
    writeFileSync(join(work, path), text);
  }
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "the run's work");
  git(work, "push", "-q");
}

const format = (run: CommandRunner, sha = startSha) =>
  formatChangedFiles({
    workDir: work,
    startSha: sha,
    env: { ...CLEAN_ENV, GITHUB_TOKEN: "made-up-token" },
    tmpDir: join(dir, "tmp"),
    run,
  });

describe("formatting the run's changed files before the pull request (integration: real git, D-507)", () => {
  it("formats only the files the run changed, commits them as the run and pushes", async () => {
    installPrettier(work);
    runCommits({
      "components/a/A.tsx": "export const A = 1;   \n",
      "added.css": "a {}\n",
    });
    expect(await format(runner())).toEqual({ formatted: true, files: 2 });
    expect(readFileSync(join(work, "components/a/A.tsx"), "utf8")).toBe(
      "export const A = 1;\n",
    );
    // A file from before the run is not touched.
    expect(readFileSync(join(work, "old.ts"), "utf8")).toBe("const old = 1;   \n");
    expect(git(remote, "log", "-1", "--format=%s|%an|%ae", "HEAD")).toBe(
      `${FORMAT_COMMIT_MESSAGE}|Foreman Designer|designer@foreman.invalid`,
    );
    expect(git(remote, "show", "--name-only", "--format=", "HEAD")).toBe(
      "components/a/A.tsx",
    );
    const prettier = calls.find((c) => c.file.endsWith("prettier"));
    expect(prettier?.args.slice(0, 3)).toEqual(["--write", "--ignore-unknown", "--"]);
    expect(prettier?.env).toMatchObject({
      HOME: work,
      HUSKY: "0",
      npm_config_cache: join(dir, "tmp", "foreman-npm-cache"),
    });
    expect(calls.some((c) => c.file === "npm")).toBe(false);
  });

  it("installs the lockfile's packages first when Prettier is not installed, with no install scripts", async () => {
    runCommits({ "a.ts": "const a = 1;  \n" });
    expect(await format(runner({ installs: true }))).toEqual({
      formatted: true,
      files: 1,
    });
    expect(calls[0]).toMatchObject({
      file: "npm",
      args: ["ci", "--ignore-scripts", "--no-audit", "--no-fund"],
    });
    // The installed packages are never committed.
    expect(git(remote, "show", "--name-only", "--format=", "HEAD")).toBe("a.ts");
  });

  it("commits nothing when the run's files are already formatted", async () => {
    installPrettier(work);
    runCommits({ "a.ts": "const a = 1;\n" });
    const before = git(remote, "rev-parse", "HEAD");
    expect(await format(runner())).toEqual({
      formatted: false,
      reason: "already_formatted",
    });
    expect(git(remote, "rev-parse", "HEAD")).toBe(before);
  });

  it.each([
    ["no change since the run started", () => undefined, "no_changes"],
    [
      "a project that does not list Prettier",
      () => {
        writeFileSync(join(work, "package.json"), "{}");
        runCommits({ "a.ts": "x;  \n" });
      },
      "no_formatter",
    ],
  ])("leaves the branch as it is for %s", async (_label, setup, reason) => {
    installPrettier(work);
    setup();
    const before = git(remote, "rev-parse", "HEAD");
    expect(await format(runner())).toEqual({ formatted: false, reason });
    expect(git(remote, "rev-parse", "HEAD")).toBe(before);
  });

  it("says why when npm, Prettier or the push fails, and never throws", async () => {
    runCommits({ "a.ts": "const a = 1;  \n" });
    expect(await format(runner({ npmExit: 1 }))).toEqual({
      formatted: false,
      reason: "install_failed",
    });
    installPrettier(work);
    expect(await format(runner({ prettierExit: 2 }))).toEqual({
      formatted: false,
      reason: "format_failed",
    });
    rmSync(remote, { recursive: true, force: true });
    expect(await format(runner())).toEqual({ formatted: false, reason: "push_failed" });
  });

  it("refuses a malformed start, and leaves a change too large to CI", async () => {
    installPrettier(work);
    expect(await format(runner(), "not-a-sha")).toEqual({
      formatted: false,
      reason: "no_formatter",
    });
    runCommits(
      Object.fromEntries(
        Array.from({ length: MAX_FORMATTED_FILES + 1 }, (_, i) => [
          `f/${i}.ts`,
          "x;\n",
        ]),
      ),
    );
    expect(await format(runner())).toEqual({
      formatted: false,
      reason: "too_many_files",
    });
    expect(calls).toEqual([]);
  });

  it("reads the branch's head, or null outside a repository", async () => {
    expect(await headSha(work, CLEAN_ENV)).toBe(startSha);
    expect(existsSync(join(dir, "tmp"))).toBe(false);
    expect(await headSha(dir, CLEAN_ENV)).toBeNull();
  });
});

// The Designer's work, committed and pushed before the pull request (D-526, ./save-work.ts).
// Integration with real git: the wrapper's own checkout (./repo-checkout.ts) of a local bare
// repository standing in for GitHub (file://), so the run's branch, its git identity, its push
// settings and its excludes are the ones a real run has, and nothing reaches a network.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkoutRepository, execGit, type GitRunner } from "./repo-checkout.ts";
import { headSha } from "./format-changes.ts";
import { SAVE_COMMIT_MESSAGE, saveRunWork } from "./save-work.ts";

const BRANCH = "foreman/0b8f6f8e-1c2d-4e3f-8a9b-0c1d2e3f4a5b";
const CLEAN_ENV = {
  PATH: process.env.PATH ?? "",
  HOME: tmpdir(),
  GIT_CONFIG_NOSYSTEM: "1",
};
const RUN_ENV = { ...CLEAN_ENV, GITHUB_TOKEN: "made-up-token" };

/** Git as the model runs it in the work folder: HOME is the work folder, as in the pod. */
const modelGit = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, {
    cwd,
    env: { ...CLEAN_ENV, HOME: cwd },
    encoding: "utf8",
  }).trim();

/** Git on the bare remote, standing in for GitHub. */
const remoteGit = (...args: string[]): string =>
  execFileSync("git", args, { cwd: remote, env: CLEAN_ENV, encoding: "utf8" }).trim();

const write = (root: string, files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};

let dir: string;
let remote: string;
let work: string;
/** The branch's head when the run started. */
let startSha: string;

/** Whether the run's branch is on the remote, and its head there. */
const remoteBranch = (): string | null => {
  try {
    return remoteGit("rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`);
  } catch {
    return null;
  }
};
const remoteFiles = () =>
  remoteGit("ls-tree", "-r", "--name-only", BRANCH).split("\n").filter(Boolean);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "foreman-save-work-test-"));
  const source = join(dir, "source");
  mkdirSync(source);
  const g = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
      { cwd: source, env: CLEAN_ENV },
    );
  g("init", "--quiet", "-b", "main");
  write(source, {
    "README.md": "# Example\n",
    ".gitignore": "dist/\n",
    "design/chat/spec.md": "# Spec\n",
  });
  g("add", ".");
  g("commit", "--quiet", "-m", "first");
  remote = join(dir, "remote.git");
  execFileSync("git", ["clone", "--quiet", "--bare", source, remote], {
    cwd: dir,
    env: CLEAN_ENV,
  });
  work = join(dir, "work");
  mkdirSync(work);
  await checkoutRepository({
    workDir: work,
    repository: "example-org/example",
    branch: BRANCH,
    role: "designer",
    env: RUN_ENV,
    remoteUrl: `file://${remote}`,
  });
  startSha = (await headSha(work, RUN_ENV)) as string;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const save = (gitRunner?: GitRunner, start: string = startSha) =>
  saveRunWork({
    workDir: work,
    branch: BRANCH,
    startSha: start,
    env: RUN_ENV,
    ...(gitRunner ? { git: gitRunner } : {}),
  });

describe("saveRunWork (integration with real git, D-526)", () => {
  it("commits everything the model left uncommitted and pushes the run's branch to GitHub", async () => {
    // New option pages, a changed file and a deleted one, none committed, as the bake-off's
    // models left them; and what the checkout or the project keeps out of git.
    write(work, {
      "design/chat/options/plain/index.html": "<p>plain</p>\n",
      "design/chat/options/warm/index.html": "<p>warm</p>\n",
      "design/chat/spec.md": "# Spec, edited\n",
      ".npm/_cacache/index": "cache\n",
      ".local/share/opencode/log": "log\n",
      "node_modules/prettier/index.js": "x\n",
      "dist/out.js": "built\n",
    });
    rmSync(join(work, "README.md"));
    expect(remoteBranch()).toBeNull();

    expect(await save()).toEqual({ saved: true, committed: true });
    expect(remoteBranch()).toBe(modelGit(work, "rev-parse", "HEAD"));
    expect(remoteFiles()).toEqual([
      ".gitignore",
      "design/chat/options/plain/index.html",
      "design/chat/options/warm/index.html",
      "design/chat/spec.md",
    ]);
    expect(remoteGit("show", `${BRANCH}:design/chat/spec.md`)).toBe("# Spec, edited");
    expect(remoteGit("log", "-1", "--format=%s", BRANCH)).toBe(SAVE_COMMIT_MESSAGE);
    expect(remoteGit("log", "-1", "--format=%an <%ae>", BRANCH)).toBe(
      "Foreman Designer <designer@foreman.invalid>",
    );
    expect(remoteGit("rev-parse", `${BRANCH}~1`)).toBe(startSha);
    expect(modelGit(work, "status", "--porcelain")).toBe("");
  });

  it("pushes commits the model made but never pushed, with no commit of its own", async () => {
    write(work, { "design/chat/options/plain/index.html": "<p>plain</p>\n" });
    modelGit(work, "add", "-A");
    modelGit(work, "commit", "--quiet", "-m", "Three options for the chat");
    const modelHead = modelGit(work, "rev-parse", "HEAD");

    expect(await save()).toEqual({ saved: true, committed: false });
    expect(remoteBranch()).toBe(modelHead);
    expect(remoteGit("log", "-1", "--format=%s", BRANCH)).toBe(
      "Three options for the chat",
    );
  });

  it("commits what is left on top of the model's own commits, and changes nothing a push already holds", async () => {
    write(work, { "design/chat/options/plain/index.html": "<p>plain</p>\n" });
    modelGit(work, "add", "-A");
    modelGit(work, "commit", "--quiet", "-m", "Plain option");
    modelGit(work, "push", "--quiet");
    write(work, { "design/chat/options/warm/index.html": "<p>warm</p>\n" });

    expect(await save()).toEqual({ saved: true, committed: true });
    expect(
      remoteGit("log", "--format=%s", `${startSha}..${BRANCH}`).split("\n"),
    ).toEqual([SAVE_COMMIT_MESSAGE, "Plain option"]);
    const pushed = remoteBranch();
    expect(await save()).toEqual({ saved: true, committed: false });
    expect(remoteBranch()).toBe(pushed);
  });

  it("pushes nothing when the run changed nothing", async () => {
    expect(await save()).toEqual({ saved: false, reason: "nothing_to_save" });
    expect(remoteBranch()).toBeNull();
  });

  it("commits and pushes nothing when the model left the run's branch", async () => {
    const mainBefore = remoteGit("rev-parse", "main");
    modelGit(work, "checkout", "--quiet", "-b", "main", "origin/main");
    write(work, { "design/chat/options/plain/index.html": "<p>plain</p>\n" });

    expect(await save()).toEqual({ saved: false, reason: "not_on_run_branch" });
    expect(remoteGit("rev-parse", "main")).toBe(mainBefore);
    expect(remoteBranch()).toBeNull();
    expect(modelGit(work, "status", "--porcelain")).not.toBe("");

    modelGit(work, "checkout", "--quiet", "--detach");
    expect(await save()).toEqual({ saved: false, reason: "not_on_run_branch" });
  });

  it("acts only from a full starting commit id", async () => {
    write(work, { "design/chat/options/plain/index.html": "<p>plain</p>\n" });
    for (const start of ["", "HEAD", startSha.slice(0, 7)]) {
      expect(await save(undefined, start)).toEqual({
        saved: false,
        reason: "no_start",
      });
    }
    expect(remoteBranch()).toBeNull();
  });

  it("reports a commit or a push that fails, by name", async () => {
    write(work, { "design/chat/options/plain/index.html": "<p>plain</p>\n" });
    const failing =
      (step: string): GitRunner =>
      async (args, options) =>
        args[0] === step ? { code: 1, stdout: "" } : execGit(args, options);

    expect(await save(failing("commit"))).toEqual({
      saved: false,
      reason: "commit_failed",
    });
    expect(await save(failing("push"))).toEqual({
      saved: false,
      reason: "push_failed",
    });
    expect(remoteBranch()).toBeNull();
  });
});

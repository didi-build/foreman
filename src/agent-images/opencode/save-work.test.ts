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
import {
  SAVE_COMMIT_MESSAGE,
  SAVED_WORK,
  saveRunWork,
  savedWorkSentence,
  type SaveOutcome,
} from "./save-work.ts";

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

const save = (gitRunner?: GitRunner, start: string = startSha, specStep = false) =>
  saveRunWork({
    workDir: work,
    branch: BRANCH,
    startSha: start,
    env: RUN_ENV,
    ...(gitRunner ? { git: gitRunner } : {}),
    ...(specStep ? { specStep: true } : {}),
  });
const saveSpecStep = (gitRunner?: GitRunner) => save(gitRunner, startSha, true);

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

    // The head it names is the one now on GitHub, the run's work in it (D-538).
    expect(await save()).toEqual({
      saved: true,
      committed: true,
      head: modelGit(work, "rev-parse", "HEAD"),
    });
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

    expect(await save()).toEqual({ saved: true, committed: false, head: modelHead });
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

    expect(await save()).toEqual({
      saved: true,
      committed: true,
      head: modelGit(work, "rev-parse", "HEAD"),
    });
    expect(
      remoteGit("log", "--format=%s", `${startSha}..${BRANCH}`).split("\n"),
    ).toEqual([SAVE_COMMIT_MESSAGE, "Plain option"]);
    const pushed = remoteBranch();
    expect(await save()).toEqual({ saved: true, committed: false, head: pushed });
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

describe("saveRunWork on the spec step (integration with real git, D-535)", () => {
  it("commits only what the model left under design/, and leaves every other file uncommitted", async () => {
    // As the chat item's spec run left it (2026-12-07): the spec and the brief, with half-built
    // component files beside them.
    write(work, {
      "design/chat/spec.md": "# Spec, written\n",
      "design/BRIEF.md": "# Brief, with the pick\n",
      "components/message-bubble/MessageBubble.tsx": "export {};\n",
      "components/question/Question.css": ".q {}\n",
    });
    rmSync(join(work, "README.md"));

    expect(await saveSpecStep()).toEqual({
      saved: true,
      committed: true,
      head: modelGit(work, "rev-parse", "HEAD"),
    });
    expect(remoteBranch()).toBe(modelGit(work, "rev-parse", "HEAD"));
    expect(remoteFiles()).toEqual([
      ".gitignore",
      "README.md",
      "design/BRIEF.md",
      "design/chat/spec.md",
    ]);
    expect(remoteGit("show", `${BRANCH}:design/chat/spec.md`)).toBe("# Spec, written");
    expect(remoteGit("log", "-1", "--format=%s", BRANCH)).toBe(SAVE_COMMIT_MESSAGE);
    expect(remoteGit("rev-parse", `${BRANCH}~1`)).toBe(startSha);
    // The rest is still in the work folder, uncommitted, and nothing is staged.
    expect(modelGit(work, "diff", "--cached", "--name-only")).toBe("");
    expect(
      modelGit(work, "status", "--porcelain", "--untracked-files=all")
        .split("\n")
        .sort(),
    ).toEqual([
      "?? components/message-bubble/MessageBubble.tsx",
      "?? components/question/Question.css",
      "D README.md",
    ]);
  });

  it("unstages what the model staged outside design/, so no later commit holds it", async () => {
    write(work, {
      "design/chat/spec.md": "# Spec, written\n",
      "components/plan-card/PlanCard.css": ".card {}\n",
    });
    modelGit(work, "add", "-A");

    expect(await saveSpecStep()).toEqual({
      saved: true,
      committed: true,
      head: remoteBranch(),
    });
    expect(remoteFiles()).toEqual([".gitignore", "README.md", "design/chat/spec.md"]);
    expect(modelGit(work, "diff", "--cached", "--name-only")).toBe("");
  });

  it("commits nothing when the model left work only outside design/, and unstages it", async () => {
    write(work, { "components/plan-card/PlanCard.css": ".card {}\n" });
    modelGit(work, "add", "-A");

    expect(await saveSpecStep()).toEqual({ saved: false, reason: "nothing_to_save" });
    expect(remoteBranch()).toBeNull();
    expect(modelGit(work, "diff", "--cached", "--name-only")).toBe("");
  });

  it("still pushes the model's own commits, as on any run", async () => {
    write(work, { "design/chat/spec.md": "# Spec, written\n" });
    modelGit(work, "add", "-A");
    modelGit(work, "commit", "--quiet", "-m", "Write the chat spec");
    const modelHead = modelGit(work, "rev-parse", "HEAD");

    expect(await saveSpecStep()).toEqual({
      saved: true,
      committed: false,
      head: modelHead,
    });
    expect(remoteBranch()).toBe(modelHead);
  });

  it("reports an unstage that fails, by name, and commits nothing", async () => {
    write(work, { "design/chat/spec.md": "# Spec, written\n" });
    const failing: GitRunner = async (args, options) =>
      args[0] === "reset" ? { code: 1, stdout: "" } : execGit(args, options);

    expect(await saveSpecStep(failing)).toEqual({
      saved: false,
      reason: "unstage_failed",
    });
    expect(remoteBranch()).toBeNull();
  });
});

describe("where the work is, in the sentence a failed run's error ends with (D-538)", () => {
  it("names the head the save pushed, which is the run's branch on GitHub", async () => {
    write(work, { "design/chat/options/plain/index.html": "<p>plain</p>\n" });
    const outcome = await save();
    expect(savedWorkSentence(outcome)).toBe(
      `the run's work is saved at commit ${remoteBranch()}`,
    );
  });

  it("says the run changed nothing when there was nothing to save, on the spec step nothing under design/", async () => {
    expect(savedWorkSentence(await save())).toBe(SAVED_WORK.unchanged);
    write(work, { "components/plan-card/PlanCard.css": ".card {}\n" });
    expect(savedWorkSentence(await saveSpecStep())).toBe("the run changed nothing");
  });

  it.each([
    "no_start",
    "not_on_run_branch",
    "unstage_failed",
    "status_failed",
    "commit_failed",
    "push_failed",
  ] as const)("says the work could not be saved after %s", (reason) => {
    const outcome: SaveOutcome = { saved: false, reason };
    expect(savedWorkSentence(outcome)).toBe("the run's work could not be saved");
  });

  it("says the work could not be saved after a save that threw", () => {
    expect(savedWorkSentence(null)).toBe(SAVED_WORK.notSaved);
  });

  it("reports a head git cannot name as a failed status, never as saved", async () => {
    write(work, { "design/chat/options/plain/index.html": "<p>plain</p>\n" });
    const noHead: GitRunner = async (args, options) =>
      args[0] === "rev-parse"
        ? { code: 0, stdout: "not-a-sha\n" }
        : execGit(args, options);
    expect(await save(noHead)).toEqual({ saved: false, reason: "status_failed" });
    expect(remoteBranch()).toBeNull();
  });
});

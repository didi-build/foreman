// The option folders Didi did not pick, removed before the pull request (D-515, D-547, D-548,
// ./unpicked-options.ts). Integration with real git against a local bare repository standing in
// for GitHub (file://), so nothing reaches a network.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REMOVE_COMMIT_MESSAGE, removeUnpickedOptions } from "./unpicked-options.ts";
import type { GitRunner } from "./repo-checkout.ts";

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

const OPTIONS = "design/sign-up/options";
const APPROVED = `${OPTIONS}/option2`;

let dir: string;
let remote: string;
let work: string;
/** The branch's head at checkout, before OpenCode ran: the commit the run started from. */
let start: string;

/** Files as the Designer's branch holds them: three options, a spec and a component. */
function designBranch(files: Record<string, string>) {
  const source = join(dir, "source");
  mkdirSync(source);
  git(source, "init", "--quiet", "-b", "main");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(source, path, ".."), { recursive: true });
    writeFileSync(join(source, path), text);
  }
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
  start = git(work, "rev-parse", "HEAD");
}

/**
 * What the model did during the run, committed in the work folder as the save step leaves it
 * (./save-work.ts): each file moved from one path to another, then each file written.
 */
function runCommit(change: {
  moves?: Record<string, string>;
  writes?: Record<string, string>;
}) {
  for (const [from, to] of Object.entries(change.moves ?? {})) {
    mkdirSync(dirname(join(work, to)), { recursive: true });
    renameSync(join(work, from), join(work, to));
  }
  for (const [path, text] of Object.entries(change.writes ?? {})) {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), text);
  }
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "The run's work");
}

const THREE_OPTIONS = {
  [`${OPTIONS}/option1/index.html`]: "<p>one</p>\n",
  [`${OPTIONS}/option1/notes.md`]: "One.\n",
  [`${OPTIONS}/option2/index.html`]: "<p>two</p>\n",
  [`${OPTIONS}/option3/index.html`]: "<p>three</p>\n",
  "design/sign-up/spec.md": "# Spec\n",
  "src/components/SignUp.tsx": "export const SignUp = 1;\n",
};

/** Two built options, each components and a screen, as exploration leaves them (ADR 0120). */
const TWO_BUILT_OPTIONS = {
  [`${OPTIONS}/option1/screens/start.screen.tsx`]: "export const one = 1;\n",
  [`${APPROVED}/components/field/field.tsx`]: "export const Field = 2;\n",
  [`${APPROVED}/screens/start.screen.tsx`]: "export const two = 2;\n",
  "src/components/SignUp.tsx": "export const SignUp = 1;\n",
};

/** The approved option's code moved to its permanent folders, as Finishing does (ADR 0120). */
const MOVED_TO_PERMANENT_FOLDERS = {
  [`${APPROVED}/components/field/field.tsx`]: "components/field/field.tsx",
  [`${APPROVED}/screens/start.screen.tsx`]: "screens/sign-up/start.screen.tsx",
};

const remove = (
  approvedFolder: string | undefined,
  options: { startSha?: string | null; git?: GitRunner } = {},
) =>
  removeUnpickedOptions({
    workDir: work,
    approvedFolder,
    startSha: "startSha" in options ? (options.startSha ?? null) : start,
    env: { ...CLEAN_ENV, GITHUB_TOKEN: "made-up-token" },
    ...(options.git ? { git: options.git } : {}),
  });

/** A git runner that records each call and runs nothing. */
function recordingGit() {
  const calls: string[][] = [];
  const runner: GitRunner = async (args) => {
    calls.push([...args]);
    return { code: 0, stdout: "" };
  };
  return { calls, runner };
}

/** The files at the remote's main, as GitHub would show the pull request's head. */
const remoteFiles = () =>
  git(remote, "ls-tree", "-r", "--name-only", "main").split("\n").filter(Boolean);

/** The files at the work folder's head. */
const headFiles = () =>
  git(work, "ls-tree", "-r", "--name-only", "HEAD").split("\n").filter(Boolean);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "foreman-options-test-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("removing the options Didi did not pick before the pull request (integration: real git, D-515, D-547, D-548)", () => {
  it("removes every other option folder, keeps the approved one as it was, commits as the run and pushes", async () => {
    designBranch(THREE_OPTIONS);
    expect(await remove(APPROVED)).toEqual({
      removed: true,
      folders: [`${OPTIONS}/option1`, `${OPTIONS}/option3`],
    });
    expect(existsSync(join(work, OPTIONS, "option1"))).toBe(false);
    expect(existsSync(join(work, OPTIONS, "option3"))).toBe(false);
    expect(remoteFiles()).toEqual([
      `${OPTIONS}/option2/index.html`,
      "design/sign-up/spec.md",
      "src/components/SignUp.tsx",
    ]);
    expect(git(work, "log", "-1", "--format=%an <%ae>|%s")).toBe(
      `Foreman Designer <designer@foreman.invalid>|${REMOVE_COMMIT_MESSAGE}`,
    );
    expect(git(work, "status", "--porcelain")).toBe("");
  });

  it("with the approved folder there at the start and still at the head after the run's work, removes the others and keeps it with the run's change (today's track)", async () => {
    designBranch(THREE_OPTIONS);
    runCommit({
      writes: {
        "design/sign-up/spec.md": "# Spec\n\nMore.\n",
        [`${APPROVED}/index.html`]: "<p>two, edited</p>\n",
      },
    });
    expect(await remove(APPROVED)).toEqual({
      removed: true,
      folders: [`${OPTIONS}/option1`, `${OPTIONS}/option3`],
    });
    expect(remoteFiles()).toEqual([
      `${APPROVED}/index.html`,
      "design/sign-up/spec.md",
      "src/components/SignUp.tsx",
    ]);
    expect(git(remote, "show", `main:${APPROVED}/index.html`)).toBe(
      "<p>two, edited</p>",
    );
  });

  it("with the approved folder there at the start and moved away by the run, still removes the others and never brings the approved folder back", async () => {
    designBranch(TWO_BUILT_OPTIONS);
    runCommit({ moves: MOVED_TO_PERMANENT_FOLDERS });
    expect(await remove(APPROVED)).toEqual({
      removed: true,
      folders: [`${OPTIONS}/option1`],
    });
    expect(existsSync(join(work, OPTIONS, "option1"))).toBe(false);
    expect(existsSync(join(work, APPROVED, "screens", "start.screen.tsx"))).toBe(false);
    expect(headFiles().filter((f) => f.startsWith(`${OPTIONS}/`))).toEqual([]);
    expect(remoteFiles()).toEqual([
      "components/field/field.tsx",
      "screens/sign-up/start.screen.tsx",
      "src/components/SignUp.tsx",
    ]);
    expect(git(work, "log", "-1", "--format=%s")).toBe(REMOVE_COMMIT_MESSAGE);
    expect(git(work, "status", "--porcelain")).toBe("");
  });

  it("with the approved folder moved away by an earlier run before this run started, still removes the others, since a commit before the start touched it (D-548)", async () => {
    designBranch(TWO_BUILT_OPTIONS);
    // A Finishing run that was stopped: its move was saved and pushed, the others were not removed.
    runCommit({ moves: MOVED_TO_PERMANENT_FOLDERS });
    git(work, "push", "--quiet");
    start = git(work, "rev-parse", "HEAD");
    expect(await remove(APPROVED)).toEqual({
      removed: true,
      folders: [`${OPTIONS}/option1`],
    });
    expect(remoteFiles()).toEqual([
      "components/field/field.tsx",
      "screens/sign-up/start.screen.tsx",
      "src/components/SignUp.tsx",
    ]);
    expect(git(work, "log", "-1", "--format=%s")).toBe(REMOVE_COMMIT_MESSAGE);
  });

  it("removes nothing when a folder of the approved one's name was made after the start, though the start's history has others", async () => {
    designBranch(THREE_OPTIONS);
    runCommit({ writes: { "design/sign-up/spec.md": "# Spec, again\n" } });
    git(work, "push", "--quiet");
    start = git(work, "rev-parse", "HEAD");
    runCommit({ writes: { [`${OPTIONS}/option9/index.html`]: "<p>nine</p>\n" } });
    const before = git(work, "rev-parse", "HEAD");
    expect(await remove(`${OPTIONS}/option9`)).toEqual({
      removed: false,
      reason: "approved_folder_missing",
    });
    expect(git(work, "rev-parse", "HEAD")).toBe(before);
    expect(remoteFiles()).toHaveLength(6);
  });

  it("does nothing more when the run moved the approved folder away and removed the others itself", async () => {
    designBranch(TWO_BUILT_OPTIONS);
    runCommit({ moves: MOVED_TO_PERMANENT_FOLDERS });
    git(work, "rm", "-r", "-q", "--", `${OPTIONS}/option1`);
    git(work, "commit", "-q", "-m", "Remove option1");
    const before = git(work, "rev-parse", "HEAD");
    expect(await remove(APPROVED)).toEqual({
      removed: false,
      reason: "none_to_remove",
    });
    expect(git(work, "rev-parse", "HEAD")).toBe(before);
  });

  it("does nothing more once only the approved option is left", async () => {
    designBranch({
      [`${APPROVED}/index.html`]: "<p>two</p>\n",
      "design/sign-up/spec.md": "# Spec\n",
    });
    const before = git(work, "rev-parse", "HEAD");
    expect(await remove(APPROVED)).toEqual({
      removed: false,
      reason: "none_to_remove",
    });
    expect(git(work, "rev-parse", "HEAD")).toBe(before);
  });

  it("removes nothing when the approved folder was not on the branch at the start, so a wrong path never removes every option", async () => {
    designBranch(THREE_OPTIONS);
    const before = git(work, "rev-parse", "HEAD");
    expect(await remove(`${OPTIONS}/option9`)).toEqual({
      removed: false,
      reason: "approved_folder_missing",
    });
    expect(await remove("design/other/options/option2")).toEqual({
      removed: false,
      reason: "approved_folder_missing",
    });
    expect(git(work, "rev-parse", "HEAD")).toBe(before);
    expect(remoteFiles()).toHaveLength(6);
  });

  it("removes nothing when a folder of the approved one's name appears only at the head, made by the run", async () => {
    designBranch(THREE_OPTIONS);
    runCommit({ writes: { [`${OPTIONS}/option9/index.html`]: "<p>nine</p>\n" } });
    const before = git(work, "rev-parse", "HEAD");
    expect(await remove(`${OPTIONS}/option9`)).toEqual({
      removed: false,
      reason: "approved_folder_missing",
    });
    expect(git(work, "rev-parse", "HEAD")).toBe(before);
    expect(headFiles()).toEqual(
      expect.arrayContaining([
        `${OPTIONS}/option1/index.html`,
        `${OPTIONS}/option2/index.html`,
        `${OPTIONS}/option3/index.html`,
        `${OPTIONS}/option9/index.html`,
      ]),
    );
    expect(remoteFiles()).toHaveLength(6);
  });

  it.each([[null], [""], ["abc1234"], ["A".repeat(40)]])(
    "removes nothing and runs no git when the run's start commit is missing or not a full commit id: %s",
    async (startSha) => {
      designBranch(THREE_OPTIONS);
      const { calls, runner } = recordingGit();
      expect(await remove(APPROVED, { startSha, git: runner })).toEqual({
        removed: false,
        reason: "start_commit_missing",
      });
      expect(calls).toEqual([]);
    },
  );

  it("removes nothing when the run's start commit is not in the work folder's history", async () => {
    designBranch(THREE_OPTIONS);
    const before = git(work, "rev-parse", "HEAD");
    expect(await remove(APPROVED, { startSha: "0123456789".repeat(4) })).toEqual({
      removed: false,
      reason: "start_commit_missing",
    });
    expect(git(work, "rev-parse", "HEAD")).toBe(before);
    expect(remoteFiles()).toHaveLength(6);
  });

  it("says the removal failed and removes nothing when git cannot list the folders at the head", async () => {
    designBranch(THREE_OPTIONS);
    const calls: string[][] = [];
    const headUnreadable: GitRunner = async (args) => {
      calls.push([...args]);
      if (args[0] === "ls-tree" && args[4] === start) {
        return { code: 0, stdout: `${OPTIONS}/option1\0${APPROVED}\0` };
      }
      return { code: 128, stdout: "" };
    };
    expect(await remove(APPROVED, { git: headUnreadable })).toEqual({
      removed: false,
      reason: "remove_failed",
    });
    expect(calls.map((c) => c[0])).toEqual(["ls-tree", "ls-tree"]);
  });

  it.each([
    [undefined],
    ["src/options/option2"],
    ["design/options/option2"],
    ["design/sign-up/options"],
    ["design/sign-up/../options/option2"],
    ["design/sign-up/options/option2/"],
    ["/design/sign-up/options/option2"],
  ])(
    "removes nothing for an approved folder that is not a design option folder: %s",
    async (folder) => {
      designBranch(THREE_OPTIONS);
      const { calls, runner } = recordingGit();
      expect(await remove(folder, { git: runner })).toEqual({
        removed: false,
        reason: "no_approved_option",
      });
      expect(calls).toEqual([]);
    },
  );

  it("keeps an option folder's file that is not tracked out of the commit, and a file beside the folders stays", async () => {
    designBranch({ ...THREE_OPTIONS, [`${OPTIONS}/README.md`]: "The options.\n" });
    writeFileSync(join(work, "scratch.txt"), "not the run's\n");
    expect(await remove(APPROVED)).toMatchObject({ removed: true });
    expect(remoteFiles()).toContain(`${OPTIONS}/README.md`);
    expect(remoteFiles()).not.toContain("scratch.txt");
  });

  it("says which step failed when a push is refused, and the commit stays local", async () => {
    designBranch(THREE_OPTIONS);
    rmSync(remote, { recursive: true, force: true });
    expect(await remove(APPROVED)).toEqual({ removed: false, reason: "push_failed" });
    expect(git(work, "log", "-1", "--format=%s")).toBe(REMOVE_COMMIT_MESSAGE);
  });

  it("when the approved folder is not at the start, asks git for a commit up to the start that touched it before listing the head", async () => {
    designBranch(THREE_OPTIONS);
    const calls: string[][] = [];
    const recording: GitRunner = async (args) => {
      calls.push([...args]);
      // option1 at the start and at the head; the approved folder at neither.
      if (args[0] === "ls-tree") return { code: 0, stdout: `${OPTIONS}/option1\0` };
      if (args[0] === "rev-list") return { code: 0, stdout: `${"a".repeat(40)}\n` };
      return { code: 0, stdout: "" };
    };
    expect(await remove(APPROVED, { git: recording })).toEqual({
      removed: true,
      folders: [`${OPTIONS}/option1`],
    });
    expect(calls).toEqual([
      ["ls-tree", "-d", "--name-only", "-z", start, "--", `${OPTIONS}/`],
      ["rev-list", "-1", start, "--", `${APPROVED}/`],
      ["ls-tree", "-d", "--name-only", "-z", "HEAD", "--", `${OPTIONS}/`],
      ["rm", "-r", "-q", "--", `${OPTIONS}/option1`],
      ["commit", "--quiet", "-m", REMOVE_COMMIT_MESSAGE],
      ["push", "--quiet"],
    ]);
  });

  it("says the removal failed and removes nothing when git cannot read the history up to the start", async () => {
    designBranch(THREE_OPTIONS);
    const calls: string[][] = [];
    const failing: GitRunner = async (args) => {
      calls.push([...args]);
      if (args[0] === "ls-tree") return { code: 0, stdout: `${OPTIONS}/option1\0` };
      if (args[0] === "rev-list") return { code: 128, stdout: "" };
      return { code: 0, stdout: "" };
    };
    expect(await remove(APPROVED, { git: failing })).toEqual({
      removed: false,
      reason: "remove_failed",
    });
    expect(calls.map((c) => c[0])).toEqual(["ls-tree", "rev-list"]);
  });

  it("lists the folders at the start commit, then at the head, passes the token on, keeps HOME in the work folder and turns husky and prompts off", async () => {
    designBranch(THREE_OPTIONS);
    const calls: { args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const recording: GitRunner = async (args, options) => {
      calls.push({ args: [...args], env: options.env });
      if (args[0] === "ls-tree") {
        return {
          code: 0,
          stdout: `${OPTIONS}/option1\0${APPROVED}\0`,
        };
      }
      return { code: 0, stdout: "" };
    };
    expect(await remove(APPROVED, { git: recording })).toEqual({
      removed: true,
      folders: [`${OPTIONS}/option1`],
    });
    expect(calls.map((c) => c.args)).toEqual([
      ["ls-tree", "-d", "--name-only", "-z", start, "--", `${OPTIONS}/`],
      ["ls-tree", "-d", "--name-only", "-z", "HEAD", "--", `${OPTIONS}/`],
      ["rm", "-r", "-q", "--", `${OPTIONS}/option1`],
      ["commit", "--quiet", "-m", REMOVE_COMMIT_MESSAGE],
      ["push", "--quiet"],
    ]);
    for (const { env } of calls) {
      expect(env).toMatchObject({
        GITHUB_TOKEN: "made-up-token",
        HOME: work,
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        HUSKY: "0",
      });
    }
  });
});

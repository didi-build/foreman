// The option folders Didi did not pick, removed before the pull request (D-515,
// ./unpicked-options.ts). Integration with real git against a local bare repository standing in
// for GitHub (file://), so nothing reaches a network.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
}

const THREE_OPTIONS = {
  [`${OPTIONS}/option1/index.html`]: "<p>one</p>\n",
  [`${OPTIONS}/option1/notes.md`]: "One.\n",
  [`${OPTIONS}/option2/index.html`]: "<p>two</p>\n",
  [`${OPTIONS}/option3/index.html`]: "<p>three</p>\n",
  "design/sign-up/spec.md": "# Spec\n",
  "src/components/SignUp.tsx": "export const SignUp = 1;\n",
};

const remove = (approvedFolder: string | undefined, gitRunner?: GitRunner) =>
  removeUnpickedOptions({
    workDir: work,
    approvedFolder,
    env: { ...CLEAN_ENV, GITHUB_TOKEN: "made-up-token" },
    ...(gitRunner ? { git: gitRunner } : {}),
  });

/** The files at the remote's main, as GitHub would show the pull request's head. */
const remoteFiles = () =>
  git(remote, "ls-tree", "-r", "--name-only", "main").split("\n").filter(Boolean);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "foreman-options-test-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("removing the options Didi did not pick before the pull request (integration: real git, D-515)", () => {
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

  it("removes nothing when the approved folder is not on the branch, so a wrong path never removes every option", async () => {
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
      const calls: string[][] = [];
      expect(
        await remove(folder, async (args) => {
          calls.push([...args]);
          return { code: 0, stdout: "" };
        }),
      ).toEqual({ removed: false, reason: "no_approved_option" });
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

  it("passes the token on, keeps HOME in the work folder and turns husky and prompts off", async () => {
    designBranch(THREE_OPTIONS);
    const envs: NodeJS.ProcessEnv[] = [];
    const recording: GitRunner = async (args, options) => {
      envs.push(options.env);
      if (args[0] === "ls-tree") {
        return {
          code: 0,
          stdout: `${OPTIONS}/option1\0${APPROVED}\0`,
        };
      }
      return { code: 0, stdout: "" };
    };
    expect(await remove(APPROVED, recording)).toEqual({
      removed: true,
      folders: [`${OPTIONS}/option1`],
    });
    expect(envs).toHaveLength(4);
    for (const env of envs) {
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

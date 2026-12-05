// The approved option's folder, put back as Didi approved it before the pull request (D-523,
// ./approved-option.ts). Integration with real git against a local bare repository standing in
// for GitHub (file://), so nothing reaches a network.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RESTORE_COMMIT_MESSAGE, restoreApprovedOption } from "./approved-option.ts";
import { execGit, type GitRunner } from "./repo-checkout.ts";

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

const APPROVED = "design/sign-up/options/option2";
const AS_APPROVED = {
  [`${APPROVED}/index.html`]: "<p>two</p>\n",
  [`${APPROVED}/styles.css`]: "p { color: teal; }\n",
  "design/sign-up/spec.md": "# Spec\n",
};

let dir: string;
let source: string;
let remote: string;
let work: string;
/** The commit Didi's approval captured the option at. */
let captured: string;

const commitAll = (cwd: string, message: string) => {
  git(cwd, "add", "-A");
  git(
    cwd,
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "-q",
    "-m",
    message,
  );
};

const write = (root: string, files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};

/**
 * The Designer's branch: the option as approved (captured), then `later` commits on top, pushed
 * to a bare remote that lets a commit be fetched by its id, as GitHub does. The work folder is a
 * clone of `depth` commits, as the wrapper's checkout is.
 */
function designBranch(later: ((cwd: string) => void)[] = [], depth?: number) {
  source = join(dir, "source");
  mkdirSync(source);
  git(source, "init", "--quiet", "-b", "main");
  write(source, AS_APPROVED);
  commitAll(source, "options");
  captured = git(source, "rev-parse", "HEAD");
  later.forEach((change, i) => {
    change(source);
    commitAll(source, `later ${i + 1}`);
  });
  remote = join(dir, "remote.git");
  git(dir, "clone", "--quiet", "--bare", source, remote);
  git(remote, "config", "uploadpack.allowReachableSHA1InWant", "true");
  work = join(dir, "work");
  git(
    dir,
    "clone",
    "--quiet",
    ...(depth === undefined ? [] : [`--depth=${depth}`]),
    `file://${remote}`,
    work,
  );
  git(work, "config", "user.name", "Foreman Designer");
  git(work, "config", "user.email", "designer@foreman.invalid");
}

const restore = (
  approvedFolder: string | undefined = APPROVED,
  approvedCommit: string | undefined = captured,
  gitRunner?: GitRunner,
) =>
  restoreApprovedOption({
    workDir: work,
    approvedFolder,
    approvedCommit,
    env: { ...CLEAN_ENV, GITHUB_TOKEN: "made-up-token" },
    ...(gitRunner ? { git: gitRunner } : {}),
  });

const treeAt = (cwd: string, commit: string) =>
  git(cwd, "rev-parse", `${commit}:${APPROVED}`);
const remoteHead = () => git(remote, "rev-parse", "main");
const remoteMessage = () => git(remote, "log", "-1", "--format=%s", "main");
const remoteFiles = () =>
  git(remote, "ls-tree", "-r", "--name-only", "main").split("\n").filter(Boolean);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "approved-option-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("restoreApprovedOption (integration with real git, D-523)", () => {
  it("puts the approved folder back as it was at its capture commit: an added file goes, a changed one reverts, a removed one returns", async () => {
    designBranch([
      (cwd) => {
        write(cwd, {
          [`${APPROVED}/notes.md`]: "Notes added after the pick.\n",
          [`${APPROVED}/index.html`]: "<p>two, edited</p>\n",
          "src/components/SignUp.tsx": "export const SignUp = 1;\n",
        });
        rmSync(join(cwd, APPROVED, "styles.css"));
      },
    ]);
    const approvedTree = treeAt(source, captured);
    expect(treeAt(work, "HEAD")).not.toBe(approvedTree);

    expect(await restore()).toEqual({ restored: true });
    expect(treeAt(remote, "main")).toBe(approvedTree);
    expect(remoteMessage()).toBe(RESTORE_COMMIT_MESSAGE);
    expect(git(remote, "log", "-1", "--format=%an <%ae>", "main")).toBe(
      "Foreman Designer <designer@foreman.invalid>",
    );
    // Only the folder changed: the run's other work stays.
    expect(remoteFiles()).toEqual([
      `${APPROVED}/index.html`,
      `${APPROVED}/styles.css`,
      "design/sign-up/spec.md",
      "src/components/SignUp.tsx",
    ]);
    expect(existsSync(join(work, APPROVED, "notes.md"))).toBe(false);
  });

  it("brings back an approved folder the branch deleted", async () => {
    designBranch([(cwd) => rmSync(join(cwd, APPROVED), { recursive: true })]);
    expect(await restore()).toEqual({ restored: true });
    expect(treeAt(remote, "main")).toBe(treeAt(source, captured));
  });

  it("changes nothing when the folder is as approved", async () => {
    designBranch([(cwd) => write(cwd, { "src/a.ts": "export const a = 1;\n" })]);
    const before = remoteHead();
    expect(await restore()).toEqual({ restored: false, reason: "unchanged" });
    expect(remoteHead()).toBe(before);
  });

  it("fetches the capture commit by its id when the checkout's shallow history does not hold it", async () => {
    designBranch(
      [
        (cwd) => write(cwd, { [`${APPROVED}/notes.md`]: "Added.\n" }),
        (cwd) => write(cwd, { "src/a.ts": "export const a = 1;\n" }),
      ],
      1,
    );
    expect(() => git(work, "cat-file", "-e", `${captured}^{commit}`)).toThrow();
    expect(await restore()).toEqual({ restored: true });
    expect(treeAt(remote, "main")).toBe(treeAt(source, captured));
  });

  it("changes nothing when the capture commit cannot be had, or does not hold the folder", async () => {
    designBranch([(cwd) => write(cwd, { [`${APPROVED}/notes.md`]: "Added.\n" })], 1);
    const before = remoteHead();
    expect(await restore(APPROVED, "f".repeat(40))).toEqual({
      restored: false,
      reason: "approved_commit_missing",
    });
    expect(await restore("design/sign-up/options/option9")).toEqual({
      restored: false,
      reason: "approved_folder_missing",
    });
    expect(remoteHead()).toBe(before);
  });

  it("acts only on a folder and a commit of the right shape", async () => {
    designBranch([(cwd) => write(cwd, { [`${APPROVED}/notes.md`]: "Added.\n" })]);
    const before = remoteHead();
    for (const [folder, commit] of [
      [undefined, captured],
      [APPROVED, undefined],
      ["design/sign-up/options/../../../src", captured],
      ["src/components", captured],
      [APPROVED, captured.slice(0, 7)],
      [APPROVED, "HEAD~1"],
    ] as const) {
      // Called directly: the helper's defaults would fill an undefined argument.
      const outcome = await restoreApprovedOption({
        workDir: work,
        approvedFolder: folder,
        approvedCommit: commit,
        env: { ...CLEAN_ENV, GITHUB_TOKEN: "made-up-token" },
      });
      expect(outcome).toEqual({
        restored: false,
        reason: "no_approved_option",
      });
    }
    expect(remoteHead()).toBe(before);
  });

  it("reports a push GitHub refuses, by name", async () => {
    designBranch([(cwd) => write(cwd, { [`${APPROVED}/notes.md`]: "Added.\n" })]);
    const before = remoteHead();
    const refusingPush: GitRunner = async (args, options) =>
      args[0] === "push" ? { code: 1, stdout: "" } : execGit(args, options);
    expect(await restore(APPROVED, captured, refusingPush)).toEqual({
      restored: false,
      reason: "push_failed",
    });
    expect(remoteHead()).toBe(before);
  });
});

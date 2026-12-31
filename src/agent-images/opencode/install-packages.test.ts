// Installing the project's packages before the model starts (D-674, ./install-packages.ts). Unit:
// a temporary work folder and a recorded command; npm itself never runs.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { npmCacheDir } from "./command.ts";
import type { CommandRunner } from "./format-changes.ts";
import { installPackages } from "./install-packages.ts";

let workDir: string;
let tmpDir: string;
let calls: Parameters<CommandRunner>[];

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "foreman-install-test-"));
  tmpDir = join(workDir, "tmp");
  mkdirSync(tmpDir);
  calls = [];
});
afterEach(() => rmSync(workDir, { recursive: true, force: true }));

const install = (code = 0) =>
  installPackages({
    workDir,
    tmpDir,
    env: {
      PATH: "/usr/bin",
      HTTPS_PROXY: "http://10.245.0.10:8080",
      GITHUB_TOKEN: "made-up-token",
      FOREMAN_STATE_API_TOKEN: "made-up-token",
    },
    run: async (...call) => {
      calls.push(call);
      mkdirSync(npmCacheDir(tmpDir));
      return code;
    },
  });

describe("installing the project's packages (unit: a recorded npm, D-674)", () => {
  it("installs the lockfile's packages with no script and no credential, and drops npm's cache", async () => {
    writeFileSync(join(workDir, "package-lock.json"), "{}");
    expect(await install()).toEqual({ installed: true });
    expect(calls).toEqual([
      [
        "npm",
        ["ci", "--ignore-scripts", "--no-audit", "--no-fund"],
        {
          cwd: workDir,
          env: {
            PATH: "/usr/bin",
            HTTPS_PROXY: "http://10.245.0.10:8080",
            HOME: workDir,
            TMPDIR: tmpDir,
            npm_config_cache: npmCacheDir(tmpDir),
          },
        },
      ],
    ]);
    expect(existsSync(npmCacheDir(tmpDir))).toBe(false);
  });

  it("runs nothing without a lockfile, and never throws when npm fails", async () => {
    expect(await install()).toEqual({ installed: false, reason: "no_lockfile" });
    expect(calls).toEqual([]);
    writeFileSync(join(workDir, "package-lock.json"), "{}");
    expect(await install(1)).toEqual({ installed: false, reason: "install_failed" });
  });
});

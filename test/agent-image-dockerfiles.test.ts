import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// Agent images are jobs, not services (ADR 0106 section 4): ADR 0111's digest pin, non-root
// user and Dependabot entry hold, and they declare no port and no health check. The services
// guard (service-dockerfiles.test.ts) covers src/*/Dockerfile; agent images sit one level down.

const ROOT = join("src", "agent-images");
const images = readdirSync(ROOT, { withFileTypes: true })
  .filter(
    (entry) => entry.isDirectory() && existsSync(join(ROOT, entry.name, "Dockerfile")),
  )
  .map((entry) => entry.name);

const dockerfile = (image: string) =>
  readFileSync(join(ROOT, image, "Dockerfile"), "utf8");
const instructions = (image: string, keyword: string) =>
  dockerfile(image)
    .split("\n")
    .filter((line) => new RegExp(`^${keyword}\\s`, "i").test(line));

interface DependabotUpdate {
  "package-ecosystem": string;
  directory?: string;
  ignore?: { "dependency-name": string; "update-types"?: string[] }[];
}
const updates = (
  parse(readFileSync(".github/dependabot.yml", "utf8")) as {
    updates: DependabotUpdate[];
  }
).updates;
const entry = (ecosystem: string, directory: string) =>
  updates.find(
    (u) => u["package-ecosystem"] === ecosystem && u.directory === directory,
  );
const ignoresMajor = (update: DependabotUpdate | undefined) =>
  update?.ignore?.some(
    (rule) =>
      rule["dependency-name"] === "*" &&
      rule["update-types"]?.includes("version-update:semver-major"),
  ) ?? false;

describe("agent image Dockerfiles (unit: job image conventions, ADR 0106 section 4)", () => {
  it("finds every agent image, so the checks below cannot pass on an empty list", () => {
    expect(images.sort()).toEqual([
      "claude-api",
      "claude-code",
      "eval",
      "opencode",
      "qa-fetch",
      "repo-map",
    ]);
  });

  it.each(images)("%s pins every base image by digest", (image) => {
    const from = instructions(image, "FROM");
    expect(from.length).toBeGreaterThan(0);
    for (const line of from) expect(line).toMatch(/@sha256:[0-9a-f]{64}/);
  });

  it.each(images)("%s switches to a non-root user", (image) => {
    const users = instructions(image, "USER").map((line) =>
      line.replace(/^USER\s+/i, "").trim(),
    );
    expect(users.length).toBeGreaterThan(0);
    expect(["root", "0"]).not.toContain(users.at(-1)?.split(":")[0]);
  });

  it.each(images)(
    "%s is a job: no PORT, no EXPOSE, no HEALTHCHECK, no /health",
    (image) => {
      const text = dockerfile(image);
      expect(instructions(image, "EXPOSE")).toEqual([]);
      expect(instructions(image, "HEALTHCHECK")).toEqual([]);
      expect(text).not.toMatch(/\bPORT\b/);
      expect(text).not.toMatch(/\/health\b/);
      expect(instructions(image, "CMD").at(-1)).toBe(
        `CMD ["node", "src/agent-images/${image}/main.ts"]`,
      );
    },
  );

  it.each(images)(
    "%s has a Dependabot docker entry that ignores major upgrades",
    (image) => {
      const update = entry("docker", `/src/agent-images/${image}`);
      expect(update).toBeDefined();
      expect(ignoresMajor(update)).toBe(true);
    },
  );

  it("pins the Claude Code CLI to an exact version in the image only, tracked by Dependabot", () => {
    const cli = JSON.parse(
      readFileSync(join(ROOT, "claude-code", "cli", "package.json"), "utf8"),
    ) as { dependencies: Record<string, string> };
    expect(Object.keys(cli.dependencies)).toEqual(["@anthropic-ai/claude-code"]);
    expect(cli.dependencies["@anthropic-ai/claude-code"]).toMatch(/^\d+\.\d+\.\d+$/);
    const lock = JSON.parse(
      readFileSync(join(ROOT, "claude-code", "cli", "package-lock.json"), "utf8"),
    ) as { packages: Record<string, { version?: string }> };
    expect(lock.packages["node_modules/@anthropic-ai/claude-code"]?.version).toBe(
      cli.dependencies["@anthropic-ai/claude-code"],
    );
    const root = JSON.parse(readFileSync("package.json", "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(root.dependencies["@anthropic-ai/claude-code"]).toBeUndefined();
    expect(root.devDependencies["@anthropic-ai/claude-code"]).toBeUndefined();
    expect(dockerfile("claude-code")).toContain(
      "npm ci --prefix /opt/claude-code --omit=dev",
    );
    expect(ignoresMajor(entry("npm", "/src/agent-images/claude-code/cli"))).toBe(true);
  });

  it("calls the CLI by its installed path", () => {
    expect(dockerfile("claude-code")).toContain(
      "ENV FOREMAN_CLAUDE_CLI=/opt/claude-code/node_modules/@anthropic-ai/claude-code/bin/claude.exe",
    );
  });

  it("pins the OpenCode CLI to the spike's exact version in the image only, tracked by Dependabot (D-222)", () => {
    const cli = JSON.parse(
      readFileSync(join(ROOT, "opencode", "cli", "package.json"), "utf8"),
    ) as { dependencies: Record<string, string> };
    expect(cli.dependencies).toEqual({ "opencode-ai": "1.19.6" });
    const lock = JSON.parse(
      readFileSync(join(ROOT, "opencode", "cli", "package-lock.json"), "utf8"),
    ) as { packages: Record<string, { version?: string; integrity?: string }> };
    // The integrities docs/spikes/opencode-runtime.md recorded.
    expect(lock.packages["node_modules/opencode-ai"]).toMatchObject({
      version: "1.19.6",
      integrity:
        "sha512-x0yTvlq3Cyhp3z1IhsNlktLa9M/FSbpMWiDlcGljKMTlBKdHM/um/03JedJa71N2yNlHkOvOPI0H4tbyXuuGwA==",
    });
    expect(lock.packages["node_modules/opencode-linux-x64"]).toMatchObject({
      version: "1.19.6",
      integrity:
        "sha512-SUQS023u46+2+wMUej1Cm8VSFpHUd2c6cO4m2r7suRaCgrdIjR1iXr7ebl31xb/gHzaYS65xnj1fxRqHpzhU1A==",
    });
    const root = JSON.parse(readFileSync("package.json", "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(root.dependencies["opencode-ai"]).toBeUndefined();
    expect(root.devDependencies["opencode-ai"]).toBeUndefined();
    const text = dockerfile("opencode");
    // No install script runs, and the build fails unless the binary is the one the spike checked.
    expect(text).toContain("npm ci --prefix /opt/opencode --omit=dev --ignore-scripts");
    expect(text).toContain(
      'echo "aab0a58cd7fc5a1f17495b76c08e79989d331653d8b63156aca2f6e9e36d1173  /opt/opencode/node_modules/opencode-linux-x64/bin/opencode" | sha256sum -c -',
    );
    expect(text).toContain("ENV FOREMAN_OPENCODE_CLI=/opt/opencode/bin/opencode");
    // A read-only config home that already holds the file OpenCode would otherwise write.
    expect(text).toContain("/opt/opencode/xdg-config/opencode/.gitignore");
    expect(text).toContain("chmod -R a-w /opt/opencode/xdg-config");
    expect(text).toContain("ENV FOREMAN_OPENCODE_CONFIG_HOME=/opt/opencode/xdg-config");
    expect(ignoresMajor(entry("npm", "/src/agent-images/opencode/cli"))).toBe(true);
  });

  it("pins the repo map image's TypeScript compiler and YAML parser in its own lockfile, at the root's versions, sends fetch through the proxy and holds no model SDK (D-275 (2), O-92)", () => {
    const deps = JSON.parse(
      readFileSync(join(ROOT, "repo-map", "deps", "package.json"), "utf8"),
    ) as { type: string; dependencies: Record<string, string> };
    expect(deps.type).toBe("module");
    expect(Object.keys(deps.dependencies)).toEqual(["typescript", "yaml"]);
    const root = JSON.parse(readFileSync("package.json", "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const lock = JSON.parse(
      readFileSync(join(ROOT, "repo-map", "deps", "package-lock.json"), "utf8"),
    ) as { packages: Record<string, { version?: string; integrity?: string }> };
    expect(Object.keys(lock.packages).sort()).toEqual([
      "",
      "node_modules/typescript",
      "node_modules/yaml",
    ]);
    for (const name of ["typescript", "yaml"]) {
      expect(deps.dependencies[name]).toMatch(/^\d+\.\d+\.\d+$/);
      expect(deps.dependencies[name]).toBe(
        root.dependencies[name] ?? root.devDependencies[name],
      );
      expect(lock.packages[`node_modules/${name}`]?.version).toBe(
        deps.dependencies[name],
      );
      expect(lock.packages[`node_modules/${name}`]?.integrity).toMatch(/^sha512-/);
    }
    const text = dockerfile("repo-map");
    expect(text).toContain("npm ci --omit=dev --ignore-scripts");
    expect(text).toContain("ENV NODE_USE_ENV_PROXY=1");
    const instructionsOnly = text
      .split("\n")
      .filter((line) => !line.startsWith("#"))
      .join("\n");
    expect(instructionsOnly).not.toMatch(/anthropic|opencode|claude-code|\bgit\b/i);
    expect(ignoresMajor(entry("npm", "/src/agent-images/repo-map/deps"))).toBe(true);
  });

  it("pins the weekly test job's three packages in its own lockfile at the root's versions, and copies the cases with their trees' tests and the bot files (ADR 0117, D-432)", () => {
    const deps = JSON.parse(
      readFileSync(join(ROOT, "eval", "deps", "package.json"), "utf8"),
    ) as { type: string; dependencies: Record<string, string> };
    expect(deps.type).toBe("module");
    expect(Object.keys(deps.dependencies)).toEqual([
      "@anthropic-ai/sdk",
      "typescript",
      "yaml",
    ]);
    const root = JSON.parse(readFileSync("package.json", "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    type Lock = {
      packages: Record<
        string,
        { version?: string; integrity?: string; dependencies?: Record<string, string> }
      >;
    };
    const lock = JSON.parse(
      readFileSync(join(ROOT, "eval", "deps", "package-lock.json"), "utf8"),
    ) as Lock;
    const rootLock = JSON.parse(readFileSync("package-lock.json", "utf8")) as Lock;
    for (const [name, version] of Object.entries(deps.dependencies)) {
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(version).toBe(root.dependencies[name] ?? root.devDependencies[name]);
    }
    // Every package it installs is the root lockfile's, at the same version and integrity, so the
    // image runs exactly what the tests ran; and each one is needed by the three.
    const needed = new Set<string>();
    const visit = (name: string) => {
      if (needed.has(name)) return;
      needed.add(name);
      for (const dep of Object.keys(
        lock.packages[`node_modules/${name}`]?.dependencies ?? {},
      ))
        visit(dep);
    };
    Object.keys(deps.dependencies).forEach(visit);
    expect(Object.keys(lock.packages).sort()).toEqual(
      ["", ...[...needed].map((n) => `node_modules/${n}`)].sort(),
    );
    for (const name of needed) {
      const own = lock.packages[`node_modules/${name}`];
      const theirs = rootLock.packages[`node_modules/${name}`];
      expect(own?.version, name).toBe(theirs?.version);
      expect(own?.integrity, name).toBe(theirs?.integrity);
      expect(own?.integrity, name).toMatch(/^sha512-/);
    }
    const text = dockerfile("eval");
    expect(text).toContain("npm ci --omit=dev --ignore-scripts");
    const copies = instructions("eval", "COPY");
    expect(copies).toContain("COPY eval/cases ./eval/cases");
    expect(copies).toContain("COPY contracts/bots ./contracts/bots");
    // The build context drops test files, except the case trees', which the loader checks byte
    // for byte against their sources.
    const ignored = readFileSync(".dockerignore", "utf8").split("\n");
    const dropTests = ignored.indexOf("**/*.test.ts");
    const keepTrees = ignored.indexOf("!eval/cases/*/tree/**/*.test.ts");
    expect(dropTests).toBeGreaterThanOrEqual(0);
    expect(keepTrees).toBeGreaterThan(dropTests);
    // The building cases' checks run in the image, and their right answers stay out (ADR 0141).
    const keepChecks = ignored.indexOf("!eval/cases/*/checks/*.test.ts");
    expect(keepChecks).toBeGreaterThan(dropTests);
    expect(ignored.indexOf("eval/cases/*/solution")).toBeGreaterThan(keepTrees);
    expect(ignoresMajor(entry("npm", "/src/agent-images/eval/deps"))).toBe(true);
  });

  it("gives the weekly test job the OpenCode image's own git, CLI and config home (ADR 0141)", () => {
    const steps = (image: string) => {
      const text = dockerfile(image);
      return text
        .slice(text.indexOf("RUN apt-get update"), text.indexOf("WORKDIR /app"))
        .split("\n")
        .filter((line) => line !== "" && !line.startsWith("#"));
    };
    expect(steps("opencode")).toHaveLength(14);
    expect(steps("eval")).toEqual(steps("opencode"));
  });

  it("builds QA's fetch image from Node and the files it imports only, with fetch through the proxy (O-124)", () => {
    const text = dockerfile("qa-fetch");
    const instructionsOnly = text
      .split("\n")
      .filter((line) => !line.startsWith("#"))
      .join("\n");
    // Nothing is installed or run at build time: no package, no git, no model SDK, no shell step.
    expect(instructionsOnly).not.toMatch(
      /anthropic|opencode|claude-code|\bgit\b|\bnpm\b/i,
    );
    expect(instructionsOnly).not.toMatch(/^RUN\s/m);
    expect(text).toContain("ENV NODE_USE_ENV_PROXY=1");
    // Every file it copies is one its entry imports, directly or not, plus package.json, which
    // tells Node the .ts files are ES modules.
    const copied = instructions("qa-fetch", "COPY").map(
      (line) => line.split(/\s+/).at(-2) ?? "",
    );
    const imported = new Set<string>();
    const visit = (file: string) => {
      if (imported.has(file)) return;
      imported.add(file);
      for (const match of readFileSync(file, "utf8").matchAll(
        /^import\s+(?!type\s)[^;]*?from\s+"(\.[^"]+)";/gms,
      )) {
        visit(join(file, "..", match[1] ?? ""));
      }
    };
    visit(join(ROOT, "qa-fetch", "main.ts"));
    expect(copied.sort()).toEqual(["package.json", ...imported].sort());
  });

  it("installs Chromium's headless shell in the Messages API image at the revision playwright-core pins, checked by SHA-256 (ADR 0119 slice 5b)", () => {
    const root = JSON.parse(readFileSync("package.json", "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    // The browser host needs playwright-core at run time, at its exact pin, and the image's
    // `npm ci --omit=dev` installs it.
    const version = root.dependencies["playwright-core"];
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(root.devDependencies["playwright-core"]).toBeUndefined();
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as {
      packages: Record<string, { version?: string; dev?: boolean; integrity?: string }>;
    };
    const locked = lock.packages["node_modules/playwright-core"];
    expect(locked?.version).toBe(version);
    expect(locked?.dev).toBeUndefined();
    expect(locked?.integrity).toMatch(/^sha512-/);
    const installed = JSON.parse(
      readFileSync("node_modules/playwright-core/package.json", "utf8"),
    ) as { version: string };
    expect(installed.version).toBe(version);

    const { browsers } = JSON.parse(
      readFileSync("node_modules/playwright-core/browsers.json", "utf8"),
    ) as { browsers: { name: string; revision: string; browserVersion?: string }[] };
    const shell = browsers.find((b) => b.name === "chromium-headless-shell");
    expect(shell?.browserVersion).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    const text = dockerfile("claude-api");
    // Where playwright-core looks: the browsers path, then the revision's own folder.
    expect(text).toContain("ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright");
    const folders = new Set(
      [...text.matchAll(/chromium_headless_shell-(\d+)/g)].map((m) => m[1]),
    );
    expect([...folders]).toEqual([shell?.revision]);
    // The Chrome for Testing build of that revision, by its browser version, and no other.
    const urls = [...text.matchAll(/https:\/\/\S+\.zip/g)].map((m) => m[0]);
    expect(urls).toEqual([
      `https://storage.googleapis.com/chrome-for-testing-public/${shell?.browserVersion}/linux64/chrome-headless-shell-linux64.zip`,
    ]);
    // Every revision and version the comments name is that one too, so none goes stale.
    expect(
      new Set([...text.matchAll(/\b\d{3}\.\d+\.\d{4}\.\d+\b/g)].map((m) => m[0])),
    ).toEqual(new Set([shell?.browserVersion]));
    expect(new Set([...text.matchAll(/revision (\d+)/g)].map((m) => m[1]))).toEqual(
      new Set([shell?.revision]),
    );
    // The build fails unless the archive is the pinned one: no placeholder, a real SHA-256.
    expect(text).toMatch(
      /echo "[0-9a-f]{64} {2}\/tmp\/chrome-headless-shell-linux64\.zip" \| sha256sum -c -/,
    );
    // Installed as root, read-only, before the switch to the node user; the download tools go.
    const user = text.indexOf("USER node");
    expect(text.indexOf("sha256sum -c -")).toBeLessThan(user);
    expect(text).toContain("chmod -R a-w /opt/ms-playwright");
    expect(text).toContain("apt-get purge -y --auto-remove curl unzip");
  });

  it("copies into each image only folders whose values it imports", () => {
    // An image starts with Node's type stripping, so a value import from a folder its Dockerfile
    // does not copy crashes it at start. `import type` lines are erased and may point anywhere.
    for (const image of images) {
      const copied = instructions(image, "COPY")
        .map((line) => line.split(/\s+/).at(-2) ?? "")
        .filter(
          (source) =>
            source.startsWith("src/") ||
            source.startsWith("scripts/") ||
            // CI's static server, which the browser host reuses (ADR 0119 slice 5b).
            source.startsWith(".github/scripts/"),
        );
      const files = readdirSync(join(ROOT, image), {
        recursive: true,
        encoding: "utf8",
      })
        .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
        .map((file) => join(ROOT, image, file));
      const seen = new Set<string>();
      const visit = (file: string) => {
        if (seen.has(file)) return;
        seen.add(file);
        const text = readFileSync(file, "utf8");
        for (const match of text.matchAll(
          /^import\s+(?!type\s)[^;]*?from\s+"(\.[^"]+)";/gms,
        )) {
          const target = join(file, "..", match[1] ?? "");
          expect(
            copied.some(
              (source) => target === source || target.startsWith(`${source}/`),
            ),
            `${file} imports ${target}, which the ${image} Dockerfile does not copy`,
          ).toBe(true);
          visit(target);
        }
      };
      files.forEach(visit);
    }
  });

  it("runs the browser canary inside the built Messages API image, unprivileged, read-only and offline (ADR 0119 slice 5b)", () => {
    const script = readFileSync("scripts/check-agent-container.sh", "utf8");
    const step = script.slice(script.indexOf('if [ "${name}" = "claude-api" ]; then'));
    for (const flag of [
      "--read-only",
      "--user 1000:1000",
      "--cap-drop ALL",
      "--security-opt no-new-privileges",
      "--network none",
      '"${PWD}/test/fixtures:/fixtures:ro"',
      "/fixtures/browser-canary/canary.mjs /app/src/agent-images/claude-api/browser-host.ts",
    ]) {
      expect(step, flag).toContain(flag);
    }
    expect(script).not.toMatch(/--privileged|--cap-add|--network host/);
  });

  it("is built and checked in CI by the agent container script", () => {
    const workflow = readFileSync(".github/workflows/containers.yml", "utf8");
    expect(workflow).toContain("src/agent-images/*/Dockerfile");
    expect(workflow).toContain("scripts/check-agent-container.sh");
  });
});

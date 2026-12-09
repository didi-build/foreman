// Broader: the render step end to end (scripts/render-screenshots.ts) with a real headless browser,
// against this repo's own gallery (components/example-button) and synthetic option pages
// (test/fixtures/screenshots/option-page) in a throwaway git repository, for the options a pull
// request changes and for every option at the head (D-281), and against a throwaway copy of this
// repo's gallery and sample screen (screens/example) with a screen in an option folder, for the
// screens bundle (ADR 0120 slice 2). The bundles it writes must pass the runner's manifest check,
// and the manifest records the renderer (ADR 0120 6.2, D-540). The screen render mode's frozen
// clock and seeded randomness are checked in the page itself. Skipped when no Playwright browser is
// installed, which is the case in CI's normal test job; the screenshots workflow runs the script in
// CI instead. The check of `RENDERER_IMAGE` needs no browser and always runs.
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";

import { readScreenshotManifest } from "../src/core/visual-comparison.ts";
import { checkBundle } from "../scripts/lib/screenshot-bundle.ts";
import {
  FROZEN_TIME,
  LAUNCH_ARGS,
  SCREEN_RENDER,
  newContext,
  newScreenContext,
} from "../scripts/render-screenshots.ts";

const browserInstalled = (() => {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

/**
 * Git without the session's injected config, with a fixed identity for the throwaway repo, and no
 * renderer image unless a test passes one.
 */
const gitEnv = (() => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env))
    if (key.startsWith("GIT_CONFIG_")) delete env[key];
  delete env.RENDERER_IMAGE;
  return {
    ...env,
    GIT_AUTHOR_NAME: "Render Test",
    GIT_AUTHOR_EMAIL: "render-test@example.invalid",
    GIT_COMMITTER_NAME: "Render Test",
    GIT_COMMITTER_EMAIL: "render-test@example.invalid",
  };
})();
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    env: gitEnv,
    encoding: "utf8",
  }).trim();

const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "foreman-render-"));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const render = (args: string[], env: NodeJS.ProcessEnv = {}) =>
  spawnSync(
    process.execPath,
    [join(process.cwd(), "scripts/render-screenshots.ts"), ...args],
    {
      env: { ...gitEnv, ...env },
      encoding: "utf8",
      timeout: 120_000,
    },
  );

const PINNED_IMAGE = `mcr.microsoft.com/playwright:v1.65.1-noble@sha256:${"f".repeat(64)}`;

describe("the render step's renderer image (unit: no browser)", () => {
  it("refuses a RENDERER_IMAGE that is not pinned by digest, before it launches a browser", () => {
    // Any well-formed commit: the image is checked before git or a browser, so this runs in a copy
    // of the repository that is not a git checkout too (Launchpad's template-smoke job).
    const commit = "a".repeat(40);
    for (const image of ["mcr.microsoft.com/playwright:v1.65.1-noble", ""]) {
      const result = render(
        ["--kind", "gallery", "--commit", commit, "--out", join(scratch(), "x")],
        { RENDERER_IMAGE: image },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toBe(
        "render-screenshots: RENDERER_IMAGE must name an image pinned by digest, <name>:<tag>@sha256:<64 hex>\n",
      );
    }
  });
});

describe.skipIf(!browserInstalled)(
  "render step end to end (broader: real browser)",
  () => {
    it("renders every gallery entry and variant into a bundle the runner accepts", () => {
      const commit = git(process.cwd(), "rev-parse", "HEAD");
      const out = join(scratch(), "gallery");
      const result = render(["--kind", "gallery", "--commit", commit, "--out", out]);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        "3 gallery shots, 1 spec files; manifest validated",
      );

      const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
      const read = readScreenshotManifest(manifest, commit, "gallery");
      expect("manifest" in read).toBe(true);
      expect(manifest.shots.map((s: { variant: string }) => s.variant)).toEqual([
        "Primary",
        "Secondary",
        "Disabled",
      ]);
      expect(checkBundle(out, commit, "gallery")).toEqual({
        summary: { kind: "gallery", images: 3, extras: 1 },
      });
      // A local run records the browser's version and no image.
      expect(manifest.renderer).toEqual({
        image: null,
        browser: expect.stringMatching(/^\d+(\.\d+)+$/),
      });

      // The same commit renders the same pixels; in CI the workflow's image is recorded too.
      const again = join(scratch(), "gallery");
      expect(
        render(["--kind", "gallery", "--commit", commit, "--out", again], {
          RENDERER_IMAGE: PINNED_IMAGE,
        }).status,
      ).toBe(0);
      expect(
        JSON.parse(readFileSync(join(again, "manifest.json"), "utf8")).renderer,
      ).toEqual({ image: PINNED_IMAGE, browser: manifest.renderer.browser });
      const hashes = (dir: string) =>
        JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).shots.map(
          (s: { sha256: string }) => s.sha256,
        );
      expect(hashes(again)).toEqual(hashes(out));
    }, 120_000);

    it("renders the option pages a pull request changes, with each marked region", () => {
      const repo = scratch();
      git(repo, "init", "-q", "-b", "main");
      mkdirSync(join(repo, "design/auth/old/options/calm"), { recursive: true });
      writeFileSync(
        join(repo, "design/auth/old/options/calm/index.html"),
        "<p>calm</p>\n",
      );
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "base");
      const base = git(repo, "rev-parse", "HEAD");
      cpSync(
        "test/fixtures/screenshots/option-page",
        join(repo, "design/auth/sign-in/options/bold"),
        {
          recursive: true,
        },
      );
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "head");
      const head = git(repo, "rev-parse", "HEAD");

      const out = join(scratch(), "options");
      const result = render([
        "--kind",
        "options",
        "--commit",
        head,
        "--root",
        repo,
        "--changed-since",
        base,
        "--out",
        out,
      ]);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        "1 option pages, 3 marked regions; manifest validated",
      );

      const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
      expect("manifest" in readScreenshotManifest(manifest, head, "options")).toBe(
        true,
      );
      const [option] = manifest.options;
      expect(option.option).toBe("bold");
      expect(option.path).toBe("design/auth/sign-in/options/bold");
      expect(option.width).toBe(1280);
      expect(
        option.regions.map((r: { component: string; variant: string | null }) => [
          r.component,
          r.variant,
        ]),
      ).toEqual([
        ["example-button", "Primary"],
        ["example-button", "Secondary"],
        ["example-card", null],
      ]);
      // The card is 300 wide plus 16 padding each side and a 1 pixel border each side.
      expect(option.regions[2].width).toBe(334);

      // Nothing changed under an options folder: no bundle and no failure.
      const none = join(scratch(), "none");
      const quiet = render([
        "--kind",
        "options",
        "--commit",
        head,
        "--root",
        repo,
        "--changed-since",
        head,
        "--out",
        none,
      ]);
      expect(quiet.status).toBe(0);
      expect(quiet.stdout).toContain("no option folders to render");
      expect(existsSync(none)).toBe(false);
    }, 120_000);

    it("renders every option folder at the head, unchanged ones and same names included, as head-options (D-281)", () => {
      const repo = scratch();
      git(repo, "init", "-q", "-b", "main");
      mkdirSync(join(repo, "design/billing/plans/options/bold"), { recursive: true });
      writeFileSync(
        join(repo, "design/billing/plans/options/bold/index.html"),
        "<p>approved earlier</p>\n",
      );
      cpSync(
        "test/fixtures/screenshots/option-page",
        join(repo, "design/auth/sign-in/options/bold"),
        { recursive: true },
      );
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "head");
      const head = git(repo, "rev-parse", "HEAD");

      const out = join(scratch(), "head-options");
      const args = ["--kind", "head-options", "--commit", head, "--root", repo];
      const result = render([...args, "--out", out]);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        "2 option pages, 3 marked regions; manifest validated",
      );
      const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
      expect("manifest" in readScreenshotManifest(manifest, head, "head-options")).toBe(
        true,
      );
      expect(manifest.options.map((o: { path: string }) => o.path)).toEqual([
        "design/auth/sign-in/options/bold",
        "design/billing/plans/options/bold",
      ]);

      // Rendered twice, the same commit gives the same pixels.
      const again = join(scratch(), "head-options");
      expect(render([...args, "--out", again]).status).toBe(0);
      const hashes = (dir: string) =>
        JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).options.map(
          (o: { sha256: string }) => o.sha256,
        );
      expect(hashes(again)).toEqual(hashes(out));

      const refused = render([
        ...args,
        "--changed-since",
        head,
        "--out",
        join(scratch(), "x"),
      ]);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(
        "--changed-since applies to --kind options only",
      );
    }, 120_000);

    it("renders an option page from its own folder only, so a file elsewhere in the repo cannot change it (D-285)", () => {
      const repo = scratch();
      git(repo, "init", "-q", "-b", "main");
      const folder = "design/billing/plans/options/bold";
      mkdirSync(join(repo, folder), { recursive: true });
      writeFileSync(
        join(repo, folder, "index.html"),
        [
          "<!doctype html>",
          '<link rel="stylesheet" href="own.css" />',
          '<link rel="stylesheet" href="/design/shared.css" />',
          '<div data-component="plan-card"><p>Plan</p></div>',
          "",
        ].join("\n"),
      );
      writeFileSync(join(repo, folder, "own.css"), "p { color: rgb(0, 0, 128); }\n");
      const renderWith = (sharedCss: string) => {
        writeFileSync(join(repo, "design/shared.css"), sharedCss);
        git(repo, "add", ".");
        git(repo, "commit", "-q", "--allow-empty", "-m", "head");
        const head = git(repo, "rev-parse", "HEAD");
        const out = join(scratch(), "head-options");
        const result = render([
          "--kind",
          "head-options",
          "--commit",
          head,
          "--root",
          repo,
          "--out",
          out,
        ]);
        expect(result.stderr).toBe("");
        expect(result.status).toBe(0);
        expect(result.stdout).toContain(
          `${folder}: refused 1 requests outside its folder`,
        );
        return JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")).options[0]
          .sha256 as string;
      };
      // A build pull request changing the shared file leaves the render as it was.
      expect(renderWith("body { background: rgb(255, 0, 0); }\n")).toBe(
        renderWith("body { background: rgb(0, 255, 0); }\n"),
      );
    }, 120_000);

    it("renders every screen entry, under screens/ and in an option folder, alone over the whole page into a version 2 bundle the runner accepts (ADR 0120 slice 2)", () => {
      const repo = galleryCopy();
      const option = "design/gallery/example/options/calm";
      mkdirSync(join(repo, option, "screens"), { recursive: true });
      writeFileSync(join(repo, option, "screens/welcome.screen.tsx"), CALM_WELCOME);
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "head");
      const head = git(repo, "rev-parse", "HEAD");

      const args = ["--kind", "screens", "--commit", head, "--root", repo];
      const out = join(scratch(), "screens");
      const result = render([...args, "--out", out]);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        "2 screen renders, 1 option folders with screens; manifest validated",
      );
      const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
      expect(manifest.foremanScreenshots).toBe(2);
      expect(readScreenshotManifest(manifest, head, "screens")).toHaveProperty(
        "manifest",
      );
      expect(checkBundle(out, head, "screens")).toEqual({
        summary: { kind: "screens", images: 2, extras: 1 },
      });
      // The option's screen is 1500 px tall, so the shot is the whole page; the sample under
      // screens/ is shorter than the phone's viewport, so its shot is the viewport.
      expect(
        manifest.screens.map(
          (s: { screen: string; render: string; option: unknown; file: string }) => [
            s.screen,
            s.render,
            s.option,
            s.file,
          ],
        ),
      ).toEqual([
        [
          "example/welcome",
          "phone",
          { name: "calm", path: option },
          `${option}/screens/welcome/phone.png`,
        ],
        ["example/welcome", "phone", null, "screens/example/welcome/phone.png"],
      ]);
      expect(
        manifest.screens.map((s: { width: number; height: number }) => [
          s.width,
          s.height,
        ]),
      ).toEqual([
        [375, 1500],
        [SCREEN_RENDER.viewport.width, SCREEN_RENDER.viewport.height],
      ]);
      expect(manifest.renderer).toEqual({
        image: null,
        browser: expect.stringMatching(/^\d+(\.\d+)+$/),
      });

      // The same commit renders the same pixels, the sample's date included.
      const again = join(scratch(), "screens");
      expect(render([...args, "--out", again]).status).toBe(0);
      const hashes = (dir: string) =>
        JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).screens.map(
          (s: { sha256: string }) => s.sha256,
        );
      expect(hashes(again)).toEqual(hashes(out));

      // A screen file one folder too deep is refused, not left out.
      const deep = "screens/example/more/deep.screen.tsx";
      mkdirSync(join(repo, "screens/example/more"));
      writeFileSync(join(repo, deep), "export const screen = null;\n");
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "deep");
      const refused = render([
        "--kind",
        "screens",
        "--commit",
        git(repo, "rev-parse", "HEAD"),
        "--root",
        repo,
        "--out",
        join(scratch(), "x"),
      ]);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(
        `${deep}: a screen file must be screens/<feature>/<screen>.screen.tsx`,
      );
    }, 120_000);

    it("leaves a gallery entry with no spec out of the version 1 gallery bundle, which is otherwise as before (ADR 0120 section 4)", () => {
      const repo = galleryCopy();
      mkdirSync(join(repo, "components/plain-note"));
      writeFileSync(
        join(repo, "components/plain-note/plain-note.gallery.ts"),
        [
          'import type { GalleryEntry } from "../../gallery/lib/types.js";',
          'import { ExampleButton } from "../example-button/ExampleButton.js";',
          "",
          "export const plainNoteGallery: GalleryEntry = {",
          '  id: "plain-note",',
          '  title: "Plain note",',
          '  component: ExampleButton as GalleryEntry["component"],',
          '  variants: [{ name: "Default", props: { label: "Note" } }],',
          "};",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(repo, "gallery/registry.ts"),
        [
          'import { exampleButtonGallery } from "../components/example-button/example-button.gallery.js";',
          'import { plainNoteGallery } from "../components/plain-note/plain-note.gallery.js";',
          'import type { GalleryEntry } from "./lib/types.js";',
          "",
          "export const galleryEntries: GalleryEntry[] = [exampleButtonGallery, plainNoteGallery];",
          "",
        ].join("\n"),
      );
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "head");
      const head = git(repo, "rev-parse", "HEAD");

      const out = join(scratch(), "gallery");
      const result = render([
        "--kind",
        "gallery",
        "--commit",
        head,
        "--root",
        repo,
        "--out",
        out,
      ]);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        "3 gallery shots, 1 spec files; manifest validated",
      );
      const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
      expect(
        manifest.shots.map((s: { component: string; variant: string }) => [
          s.component,
          s.variant,
        ]),
      ).toEqual([
        ["example-button", "Primary"],
        ["example-button", "Secondary"],
        ["example-button", "Disabled"],
      ]);
      expect(readScreenshotManifest(manifest, head, "gallery")).toHaveProperty(
        "manifest",
      );
    }, 120_000);

    it("refuses a commit that is not the one checked out", () => {
      const result = render([
        "--kind",
        "gallery",
        "--commit",
        "0".repeat(40),
        "--out",
        join(scratch(), "x"),
      ]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("--commit is not the commit checked out");
    });
  },
);

describe.skipIf(!browserInstalled)(
  "the screen render mode's clock and randomness (broader: real browser)",
  () => {
    it("freezes the clock and seeds randomness in a screen render, and in no other render (ADR 0120 6.2)", async () => {
      const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<!doctype html><title>probe</title>");
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const browser = await chromium.launch({ args: [...LAUNCH_ARGS] });
      const probe = async (context: BrowserContext) => {
        const page = await context.newPage();
        await page.goto(`${origin}/`);
        const seen = await page.evaluate(async () => {
          const at = Date.now();
          const later = await new Promise<number>((done) =>
            setTimeout(() => done(Date.now()), 50),
          );
          return {
            at,
            date: new Date().toISOString(),
            later,
            randoms: [Math.random(), Math.random()],
            bytes: [...crypto.getRandomValues(new Uint8Array(4))],
            uuid: crypto.randomUUID(),
          };
        });
        await page.close();
        return seen;
      };
      try {
        const screen = await newScreenContext(browser, origin);
        const first = await probe(screen);
        const secondPage = await probe(screen);
        await screen.close();
        const otherScreen = await newScreenContext(browser, origin);
        const otherContext = await probe(otherScreen);
        await otherScreen.close();

        // The clock stands at the frozen time, and still does after a timer has run.
        expect(first.date).toBe(FROZEN_TIME);
        expect(first.at).toBe(Date.parse(FROZEN_TIME));
        expect(first.later).toBe(first.at);
        // The random values are the seed's, the same in every page and every screen context.
        expect(first.randoms[0]).toBe(0.9452220401726663);
        expect(first.uuid).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        );
        expect(secondPage).toEqual(first);
        expect(otherContext).toEqual(first);

        // Every other render keeps the real clock and the browser's own randomness.
        const plain = await newContext(browser, origin);
        const real = await probe(plain);
        await plain.close();
        expect(Math.abs(real.at - Date.now())).toBeLessThan(60_000);
        expect(real.later).toBeGreaterThan(real.at);
        expect(real.randoms).not.toEqual(first.randoms);
      } finally {
        await browser.close();
        server.close();
      }
    }, 60_000);
  },
);

/** A screen in an option folder, 1500 px tall, built from the project's component. */
const CALM_WELCOME = [
  'import { ExampleButton } from "../../../../../../components/example-button/ExampleButton.js";',
  'import type { ScreenEntry } from "../../../../../../gallery/lib/types.js";',
  "",
  "function CalmWelcome() {",
  "  return (",
  '    <div style={{ height: 1500, display: "flow-root" }}>',
  "      <h1>Take your time</h1>",
  '      <ExampleButton label="Start" />',
  "    </div>",
  "  );",
  "}",
  "",
  "export const screen: ScreenEntry = {",
  '  id: "example/welcome",',
  '  title: "Calm welcome",',
  "  component: CalmWelcome,",
  "  props: {},",
  "};",
  "",
].join("\n");

/**
 * A throwaway git repository holding a copy of this repo's gallery, components, sample screen and
 * design folder, with this repo's installed packages, for the render step to build.
 */
function galleryCopy(): string {
  const repo = scratch();
  for (const path of [
    "gallery",
    "components",
    "screens",
    "design",
    "vite.config.ts",
    "package.json",
  ]) {
    cpSync(path, join(repo, path), { recursive: true });
  }
  symlinkSync(join(process.cwd(), "node_modules"), join(repo, "node_modules"));
  writeFileSync(join(repo, ".gitignore"), "node_modules\n");
  git(repo, "init", "-q", "-b", "main");
  return repo;
}

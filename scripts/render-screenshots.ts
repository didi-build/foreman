// CI's render step for the screenshot bundles (D-242, D-255, D-275 point 1, D-281, ADR 0120). Given
// the commit checked out and a kind, it renders with a headless browser and writes one bundle folder
// that the screenshots workflow uploads as the artifact the runner reads
// (`foreman-screenshots-<kind>`, src/adapters/screenshots/github-artifacts.ts):
//
//   gallery  builds the gallery, serves it on 127.0.0.1, and screenshots every registered entry
//            that links a spec, each variant in the gallery's render mode (gallery/shot-mode.ts),
//            with each entry's spec file copied in.
//   options  renders `index.html` of each option folder `design/<area>/<feature>/options/<name>/`
//            (with --changed-since, only folders the pull request changes), screenshots the whole
//            page, and records the box of each element marked `data-component` (D-255).
//   head-options
//            renders every option folder tracked at the commit the same way, in the same job as
//            the gallery, so the visual comparison crops the approved option from a render made
//            on the same machine with the same browser and fonts as the built components (D-281).
//            After a feature's spec step only its approved option's folder stays (D-253).
//   screens  builds the gallery the same way and renders every screen entry it finds
//            (`screens/<feature>/<screen>.screen.tsx`, and while exploring an option folder's
//            `screens/<screen>.screen.tsx`, ADR 0120 section 4) in the screen render mode: alone,
//            375 px wide over the whole page's height (`SCREEN_RENDER`), with the clock frozen and
//            randomness seeded. Its manifest is version 2; the other kinds stay version 1.
//
// Every page is rendered at a fixed viewport and device scale, in light mode with reduced motion,
// UTC and en-US, animations disabled for the screenshot, and every request that leaves the local
// server is refused. An option page may load only files inside its own folder (D-285): any other
// request, to the rest of the checkout included, is refused too, so an option renders from its
// folder alone and the comparison's check that the folder is unchanged (D-281) covers all of it. The written manifest is then read back with the runner's own check
// (scripts/lib/screenshot-bundle.ts `checkBundle`); any mismatch fails the step.
//
// Usage:
//   node scripts/render-screenshots.ts --kind gallery|options|head-options|screens --commit <sha>
//     --out <dir> [--root <dir>] [--changed-since <base sha>, options only]
//
// The browser is the Chromium headless shell of the installed Playwright browsers, at the revision
// the pinned playwright-core names, launched with fixed flags (`LAUNCH_ARGS`). In CI it is the one
// in Playwright's own container image, pinned by digest (ADR 0120 section 6.2, D-540); the
// workflow passes that image's reference in `RENDERER_IMAGE`, and the manifest records it with the
// browser's version. A local run records no image.
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright-core";

import { SHOT_ATTRIBUTES, SHOT_PARAMS } from "../gallery/shot-mode.ts";
import {
  OPTION_MARKERS,
  isPinnedImage,
  readRenderer,
  type BundleKind,
  type Renderer,
} from "../src/core/screenshot-manifest.ts";
import {
  OPTION_PAGE,
  checkBundle,
  galleryBundle,
  headOptionFolders,
  optionFolders,
  optionRegions,
  optionsBundle,
  screensBundle,
  screensToRender,
  writeBundle,
  type BundleSummary,
  type ListedScreen,
  type MarkedElement,
  type OptionFolder,
  type RenderedOption,
  type RenderedScreen,
  type RenderedShot,
} from "./lib/screenshot-bundle.ts";

/** The fixed viewport and device scale every screenshot is taken at. */
export const VIEWPORT = { width: 1280, height: 800 } as const;
export const DEVICE_SCALE = 1;

/**
 * The screen render (ADR 0120 section 6.1): phone width, the whole page's height, light mode and
 * device scale 1. The viewport is a common phone's; the screenshot takes the whole page, so its
 * height matters only to a screen shorter than it and to sizes relative to the viewport.
 */
export const SCREEN_RENDER = {
  name: "phone",
  viewport: { width: 375, height: 812 },
} as const;

/**
 * The time a screen render sees (ADR 0120 section 6.2): `Date.now()` and `new Date()` return it for
 * the whole render, while timers keep running (Playwright's `clock.setFixedTime`). A Wednesday
 * morning in the middle of a month, so dates a few days either side keep its month and year.
 */
export const FROZEN_TIME = "2026-06-17T09:41:00.000Z";

/** The seed of the random values a screen render draws (`seedRandomness`). */
export const RANDOM_SEED = 120;

/**
 * Fixed Chromium flags, so the same commit renders the same pixels on every machine that runs the
 * pinned image (ADR 0120 section 6.2, D-540). They come on top of Playwright's own defaults, which
 * already hide scrollbars in headless mode.
 */
export const LAUNCH_ARGS: readonly string[] = [
  // Skia picks faster drawing code at run time from the CPU's features (SSE, AVX and so on). This
  // keeps it on its baseline code, so another CPU model on another hosted runner draws the same.
  "--disable-skia-runtime-opts",
  // Draw on the CPU only: no GPU process and no SwiftShader GPU emulation, whose generated code
  // also depends on the CPU. Hosted runners have no GPU; this makes the software path certain.
  "--disable-gpu",
  // Text without font hinting, so glyph shapes do not depend on the fonts' or fontconfig's
  // hinting settings.
  "--font-render-hinting=none",
  // Text with greyscale antialiasing, never subpixel (LCD) colour fringes, which depend on whether
  // a layer is opaque and on font settings.
  "--disable-lcd-text",
  // Colours in sRGB whatever colour profile the machine has. Playwright passes it today too; it
  // is listed so the renders do not depend on Playwright's defaults.
  "--force-color-profile=srgb",
];

const KINDS: readonly BundleKind[] = ["gallery", "options", "head-options", "screens"];
const COMMIT = /^[0-9a-f]{40}$/;
const NAV_TIMEOUT_MS = 30_000;

class RenderError extends Error {}

// ---- A static server on 127.0.0.1 ----------------------------------------------------------------

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

/**
 * Serves files under `root` read-only. No path outside it and no dot-named file or folder (so no
 * `.git` or `.env`). With `fallback`, an unknown path serves that file (the gallery's single page).
 */
async function serve(
  root: string,
  fallback?: string,
): Promise<{ origin: string; server: Server }> {
  const base = resolve(root);
  const server = createServer((req, res) => {
    const send = (status: number, body: Uint8Array | string, type = "text/plain") => {
      res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
      res.end(body);
    };
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, "");
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    } catch {
      return send(400, "");
    }
    const parts = path.split("/").filter((p) => p !== "");
    if (parts.some((p) => p.startsWith(".") || p.includes("\\") || p.includes("\0"))) {
      return send(404, "");
    }
    let file = join(base, ...parts);
    if (file !== base && !file.startsWith(base + sep)) return send(404, "");
    try {
      if (statSync(file).isDirectory()) file = join(file, "index.html");
      return send(
        200,
        readFileSync(file),
        TYPES[extname(file)] ?? "application/octet-stream",
      );
    } catch {
      if (fallback) return send(200, readFileSync(fallback), TYPES[".html"]);
      return send(404, "");
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new RenderError("the local server has no port");
  return { origin: `http://127.0.0.1:${address.port}`, server };
}

// ---- The browser ---------------------------------------------------------------------------------

/** A context with every render's controls, at the given viewport. */
export async function newContext(
  browser: Browser,
  origin: string,
  viewport: { width: number; height: number } = VIEWPORT,
): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: DEVICE_SCALE,
    colorScheme: "light",
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "UTC",
    serviceWorkers: "block",
  });
  // Only the local server: a page that reaches the network would not render the same twice.
  await context.route("**/*", (route) =>
    route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort(),
  );
  return context;
}

/**
 * A context for one screen render: every render's controls at the screen render's size, plus, in
 * this mode only, a frozen clock and seeded randomness (ADR 0120 section 6.2), so a screen that
 * shows today's date or draws random sample values renders the same every time. Each screen gets
 * its own context, so nothing one screen stores reaches the next.
 */
export async function newScreenContext(
  browser: Browser,
  origin: string,
): Promise<BrowserContext> {
  const context = await newContext(browser, origin, SCREEN_RENDER.viewport);
  await context.clock.setFixedTime(Date.parse(FROZEN_TIME));
  await context.addInitScript(seedRandomness, RANDOM_SEED);
  return context;
}

/**
 * Runs in each screen page before the page's own scripts: `Math.random`, `crypto.getRandomValues`
 * and `crypto.randomUUID` all draw from one generator (mulberry32) started at `seed`, so every
 * page draws the same values in the same order. Playwright sends this function's source to the
 * page, so it uses nothing from outside it.
 */
function seedRandomness(seed: number): void {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  Math.random = next;
  crypto.getRandomValues = <T extends ArrayBufferView | null>(array: T): T => {
    if (array) {
      const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(next() * 256);
    }
    return array;
  };
  crypto.randomUUID = () => {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
}

const SCREENSHOT = { animations: "disabled", caret: "hide", scale: "css" } as const;

/** Collects the page's uncaught errors, to fail the render on after it. */
function pageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

// ---- The built gallery ---------------------------------------------------------------------------

interface ListedEntry {
  id: string;
  /** The spec the entry links, or null when it links none (ADR 0120 section 4). */
  specPath: string | null;
  variants: string[];
}

function buildGallery(root: string, outDir: string): void {
  const vite = join(root, "node_modules", "vite", "bin", "vite.js");
  execFileSync(
    process.execPath,
    [vite, "build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "warn"],
    {
      cwd: root,
      stdio: ["ignore", "inherit", "inherit"],
    },
  );
}

/** Builds the gallery at `root`, serves it on 127.0.0.1 for `use`, then removes the build. */
async function withGallery<T>(
  root: string,
  use: (origin: string) => Promise<T>,
): Promise<T> {
  const built = mkdtempSync(join(tmpdir(), "foreman-gallery-"));
  try {
    buildGallery(root, built);
    const { origin, server } = await serve(built, join(built, "index.html"));
    try {
      return await use(origin);
    } finally {
      server.close();
    }
  } finally {
    rmSync(built, { recursive: true, force: true });
  }
}

/** The gallery's normal page, opened in `page`: the entries and screens it lists. */
async function readListing(
  page: Page,
  origin: string,
): Promise<{ entries: ListedEntry[]; screens: ListedScreen[] }> {
  await page.goto(`${origin}/gallery`, { waitUntil: "load", timeout: NAV_TIMEOUT_MS });
  await page.waitForSelector(`[${SHOT_ATTRIBUTES.listing}]`, {
    timeout: NAV_TIMEOUT_MS,
  });
  return page.evaluate(
    (a) => ({
      entries: [...document.querySelectorAll(`[${a.entry}]`)].map((s) => ({
        id: s.getAttribute(a.entry) ?? "",
        specPath: s.getAttribute(a.spec),
        variants: [...s.querySelectorAll(`[${a.variant}]`)].map(
          (v) => v.getAttribute(a.variant) ?? "",
        ),
      })),
      screens: [...document.querySelectorAll(`[${a.screen}]`)].map((s) => ({
        id: s.getAttribute(a.screen) ?? "",
        source: s.getAttribute(a.screenSource) ?? "",
      })),
    }),
    SHOT_ATTRIBUTES,
  );
}

// ---- Gallery -------------------------------------------------------------------------------------

export async function renderGallery(
  browser: Browser,
  root: string,
  commit: string,
  out: string,
  renderer: Renderer,
): Promise<BundleSummary> {
  await withGallery(root, async (origin) => {
    const context = await newContext(browser, origin);
    const page = await context.newPage();
    const errors = pageErrors(page);
    const listed = (await readListing(page, origin)).entries;
    if (listed.length === 0) throw new RenderError("the gallery lists no entries");
    // The version 1 manifest needs a spec for every shot, and only spec components are compared
    // from it, so an entry with no spec (ADR 0120 section 4) is left out of the gallery bundle.
    const entries = listed.flatMap(({ specPath, ...e }) =>
      specPath === null ? [] : [{ ...e, specPath }],
    );
    if (entries.length === 0) {
      throw new RenderError(
        "no gallery entry links a spec, so there is no gallery bundle",
      );
    }

    const shots: RenderedShot[] = [];
    const specs = new Map<string, Uint8Array>();
    for (const entry of entries) {
      if (!specs.has(entry.specPath)) {
        try {
          specs.set(entry.specPath, readFileSync(join(root, entry.specPath)));
        } catch {
          throw new RenderError(
            `gallery entry ${entry.id}: its spec ${entry.specPath} is not in the commit`,
          );
        }
      }
      for (const [index, variant] of entry.variants.entries()) {
        const query = new URLSearchParams({
          [SHOT_PARAMS.entry]: entry.id,
          [SHOT_PARAMS.variant]: variant,
        });
        await page.goto(`${origin}/gallery?${query}`, {
          waitUntil: "load",
          timeout: NAV_TIMEOUT_MS,
        });
        const frame = page.locator(
          `[${SHOT_ATTRIBUTES.shot}][${SHOT_ATTRIBUTES.ready}="true"]`,
        );
        await frame.waitFor({ timeout: NAV_TIMEOUT_MS });
        const png = await frame.screenshot(SCREENSHOT);
        shots.push({
          component: entry.id,
          variant,
          index,
          specPath: entry.specPath,
          png,
        });
      }
    }
    if (errors.length > 0)
      throw new RenderError(`the gallery threw an error: ${errors[0]}`);
    await context.close();
    writeBundle(out, galleryBundle(commit, shots, specs, renderer));
  });
  return checked(out, commit, "gallery");
}

// ---- Screens -------------------------------------------------------------------------------------

/**
 * Every screen entry the gallery finds, under `screens/` and in option folders (ADR 0120), each
 * rendered alone in its own screen context over the whole page. Null when there is none.
 */
export async function renderScreens(
  browser: Browser,
  root: string,
  commit: string,
  out: string,
  renderer: Renderer,
): Promise<BundleSummary | null> {
  const tracked = gitLines(root, ["ls-files"]);
  const written = await withGallery(root, async (origin) => {
    const context = await newContext(browser, origin);
    const page = await context.newPage();
    const errors = pageErrors(page);
    const listed = (await readListing(page, origin)).screens;
    await context.close();
    if (errors.length > 0)
      throw new RenderError(`the gallery threw an error: ${errors[0]}`);
    const found = screensToRender(listed, tracked);
    if ("problem" in found) throw new RenderError(found.problem);
    if (found.screens.length === 0) return false;
    const rendered: RenderedScreen[] = [];
    for (const screen of found.screens) {
      const png = await renderScreen(browser, origin, screen.source);
      rendered.push({ ...screen, render: SCREEN_RENDER.name, png });
    }
    writeBundle(out, screensBundle(commit, rendered, renderer));
    return true;
  });
  return written ? checked(out, commit, "screens") : null;
}

/** One screen entry in the screen render mode, screenshot over the whole page. */
async function renderScreen(
  browser: Browser,
  origin: string,
  source: string,
): Promise<Uint8Array> {
  const context = await newScreenContext(browser, origin);
  try {
    const page = await context.newPage();
    const errors = pageErrors(page);
    const query = new URLSearchParams({ [SHOT_PARAMS.screen]: source });
    await page.goto(`${origin}/gallery?${query}`, {
      waitUntil: "load",
      timeout: NAV_TIMEOUT_MS,
    });
    await page
      .locator(`[${SHOT_ATTRIBUTES.screenShot}][${SHOT_ATTRIBUTES.ready}="true"]`)
      .waitFor({ timeout: NAV_TIMEOUT_MS });
    const png = await page.screenshot({ ...SCREENSHOT, fullPage: true });
    if (errors.length > 0)
      throw new RenderError(`${source}: the screen threw an error: ${errors[0]}`);
    return png;
  } finally {
    await context.close();
  }
}

// ---- Options -------------------------------------------------------------------------------------

function gitLines(root: string, args: string[]): string[] {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" })
    .split("\n")
    .filter((l) => l !== "");
}

export async function renderOptions(
  browser: Browser,
  root: string,
  commit: string,
  out: string,
  renderer: Renderer,
  changedSince?: string,
): Promise<BundleSummary | null> {
  const tracked = gitLines(root, ["ls-files"]);
  const changed =
    changedSince === undefined
      ? undefined
      : gitLines(root, ["diff", "--name-only", `${changedSince}...HEAD`]);
  const found = optionFolders(tracked, changed);
  if ("problem" in found) throw new RenderError(found.problem);
  if (found.folders.length === 0) return null;
  return renderOptionPages(
    browser,
    root,
    commit,
    out,
    renderer,
    found.folders,
    "options",
  );
}

/** Every option folder at the commit, for the visual comparison (D-281). */
export async function renderHeadOptions(
  browser: Browser,
  root: string,
  commit: string,
  out: string,
  renderer: Renderer,
): Promise<BundleSummary | null> {
  const found = headOptionFolders(gitLines(root, ["ls-files"]));
  if ("problem" in found) throw new RenderError(found.problem);
  if (found.folders.length === 0) return null;
  return renderOptionPages(
    browser,
    root,
    commit,
    out,
    renderer,
    found.folders,
    "head-options",
  );
}

async function renderOptionPages(
  browser: Browser,
  root: string,
  commit: string,
  out: string,
  renderer: Renderer,
  folders: readonly OptionFolder[],
  kind: "options" | "head-options",
): Promise<BundleSummary> {
  const { origin, server } = await serve(root);
  try {
    const context = await newContext(browser, origin);
    const rendered: RenderedOption[] = [];
    for (const folder of folders) {
      const page = await context.newPage();
      // Only this option's own folder (D-285); a page route runs before the context's.
      const own = `${origin}/${folder.path}/`;
      let refused = 0;
      await page.route("**/*", (route) => {
        if (route.request().url().startsWith(own)) return route.continue();
        refused += 1;
        return route.abort();
      });
      await page.goto(`${origin}/${folder.path}/${OPTION_PAGE}`, {
        waitUntil: "load",
        timeout: NAV_TIMEOUT_MS,
      });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const marked: MarkedElement[] = await page.$$eval(
        `[${OPTION_MARKERS.component}]`,
        (els, m) =>
          els.map((el) => {
            const r = el.getBoundingClientRect();
            const attributes: Record<string, string | undefined> = {
              [m.component]: el.getAttribute(m.component) ?? undefined,
            };
            const variant = el.getAttribute(m.variant);
            if (variant !== null) attributes[m.variant] = variant;
            return {
              attributes,
              box: {
                x: r.left + window.scrollX,
                y: r.top + window.scrollY,
                width: r.width,
                height: r.height,
              },
            };
          }),
        OPTION_MARKERS,
      );
      const png = await page.screenshot({ ...SCREENSHOT, fullPage: true });
      await page.close();
      if (refused > 0) {
        console.log(`${folder.path}: refused ${refused} requests outside its folder`);
      }
      const { width, height } = pngSize(png);
      const regions = optionRegions(marked, { width, height });
      if ("problem" in regions)
        throw new RenderError(`${folder.path}: ${regions.problem}`);
      rendered.push({ ...folder, png, regions: regions.regions });
    }
    await context.close();
    writeBundle(out, optionsBundle(commit, rendered, kind, renderer));
  } finally {
    server.close();
  }
  return checked(out, commit, kind);
}

/** Width and height from a PNG's header. */
function pngSize(png: Uint8Array): { width: number; height: number } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function checked(out: string, commit: string, kind: BundleKind): BundleSummary {
  const result = checkBundle(out, commit, kind);
  if ("problem" in result) {
    throw new RenderError(
      `the written ${kind} manifest fails the runner's check: ${result.problem}`,
    );
  }
  return result.summary;
}

// ---- Command line --------------------------------------------------------------------------------

export function describeSummary(
  summary: BundleSummary,
  commit: string,
  out: string,
): string {
  const what =
    summary.kind === "gallery"
      ? `${summary.images} gallery shots, ${summary.extras} spec files`
      : summary.kind === "screens"
        ? `${summary.images} screen renders, ${summary.extras} option folders with screens`
        : `${summary.images} option pages, ${summary.extras} marked regions`;
  return `render-screenshots: ${summary.kind} bundle for ${commit}: ${what}; manifest validated (${join(out, "manifest.json")})`;
}

async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      kind: { type: "string" },
      commit: { type: "string" },
      out: { type: "string" },
      root: { type: "string" },
      "changed-since": { type: "string" },
    },
    strict: true,
  });
  const kind = KINDS.find((k) => k === values.kind);
  if (!kind)
    throw new RenderError("--kind must be gallery, options, head-options or screens");
  const commit = values.commit ?? "";
  if (!COMMIT.test(commit))
    throw new RenderError("--commit must be a full 40-character commit sha");
  if (!values.out) throw new RenderError("--out is required");
  const image = process.env.RENDERER_IMAGE;
  if (image !== undefined && !isPinnedImage(image)) {
    throw new RenderError(
      "RENDERER_IMAGE must name an image pinned by digest, <name>:<tag>@sha256:<64 hex>",
    );
  }
  const changedSince = values["changed-since"];
  if (changedSince !== undefined && !COMMIT.test(changedSince)) {
    throw new RenderError("--changed-since must be a full 40-character commit sha");
  }
  if (changedSince !== undefined && kind !== "options") {
    throw new RenderError("--changed-since applies to --kind options only");
  }
  const root = resolve(values.root ?? process.cwd());
  const out = resolve(values.out);
  const head = gitLines(root, ["rev-parse", "HEAD"])[0];
  if (head !== commit) throw new RenderError("--commit is not the commit checked out");

  const browser = await chromium.launch({ args: [...LAUNCH_ARGS] });
  try {
    const renderer = readRenderer({ image: image ?? null, browser: browser.version() });
    if (!renderer)
      throw new RenderError("the browser's version is not a version number");
    const summary =
      kind === "gallery"
        ? await renderGallery(browser, root, commit, out, renderer)
        : kind === "screens"
          ? await renderScreens(browser, root, commit, out, renderer)
          : kind === "options"
            ? await renderOptions(browser, root, commit, out, renderer, changedSince)
            : await renderHeadOptions(browser, root, commit, out, renderer);
    const nothing = kind === "screens" ? "screen entries" : "option folders";
    console.log(
      summary
        ? describeSummary(summary, commit, out)
        : `render-screenshots: no ${nothing} to render; no ${kind} bundle written`,
    );
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof RenderError ? error.message : String(error);
    console.error(`render-screenshots: ${message}`);
    process.exit(1);
  });
}

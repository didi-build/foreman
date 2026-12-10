// The plain parts of CI's render step for the screenshot bundles (D-242, D-275 point 1, ADR 0120):
// which screen entries to render, file names inside a bundle, writing the bundle and checking it
// with the runner's own manifest check (src/core/screenshot-manifest.ts `readScreenshotManifest`)
// and PNG reader. The kit renders two kinds, `gallery` and `screens`; since ADR 0120 slice 6c it
// renders no option pages (D-552). The browser part is in scripts/render-screenshots.ts. Problems
// are fixed text plus the repository path they concern.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import { pngCodec } from "../../src/adapters/screenshots/png.ts";
import {
  MANIFEST,
  readScreenshotManifest,
  type BundleKind,
  type GalleryShot,
  type Renderer,
  type ScreenOption,
  type ScreenShot,
  type ScreenshotManifest,
} from "../../src/core/screenshot-manifest.ts";

/** The kinds the kit renders and checks: the gallery and the screens (D-552). */
export type KitKind = Extract<BundleKind, "gallery" | "screens">;

/** The manifest of a kind the kit renders. */
export type KitManifest = Extract<ScreenshotManifest, { kind: KitKind }>;

export const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

// ---- Screen entries ------------------------------------------------------------------------------

/** Names as the runner's manifest check takes them: a feature, a screen file or an option. */
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** A screen entry under `screens/<feature>/` (ADR 0120 section 4). */
const SCREEN_FILE = /^screens\/([^/]+)\/([^/]+)\.screen\.tsx$/;
/** A screen entry in an option folder's `screens/` while exploring (ADR 0120 sections 3 and 4). */
const OPTION_SCREEN_FILE =
  /^(design\/[^/]+\/([^/]+)\/options\/([^/]+))\/screens\/([^/]+)\.screen\.tsx$/;
/** Any screen file where a screen entry might be put, found or not. */
const ANY_SCREEN_FILE = /^(?:screens|design)\/.*\.screen\.tsx$/;

/** A screen entry as the gallery's normal page lists it: its declared id and its file. */
export interface ListedScreen {
  id: string;
  source: string;
}

/** A screen entry to render: its id, its file, and the option folder it sits in, if any. */
export interface ScreenToRender {
  screen: string;
  source: string;
  option: ScreenOption | null;
}

/**
 * The screen entries to render, from what the gallery lists and the commit's tracked files, in
 * file order. Every tracked screen file under `screens/` or `design/` must be one the gallery
 * found by its file pattern, and every one it lists must be tracked, so a screen put one folder
 * too deep is a problem instead of a screen left out. Each entry's id must be `<feature>/<screen>`
 * from its path, which is also how a file that exports no `screen` shows, and its feature, name
 * and option must be names the manifest takes.
 */
export function screensToRender(
  listed: readonly ListedScreen[],
  tracked: readonly string[],
): { screens: ScreenToRender[] } | { problem: string } {
  const sources = new Set(listed.map((s) => s.source));
  const misplaced = tracked.find((f) => ANY_SCREEN_FILE.test(f) && !sources.has(f));
  if (misplaced !== undefined) {
    return {
      problem: `${misplaced}: a screen file must be screens/<feature>/<screen>.screen.tsx or in an option folder's screens/, where the gallery finds it`,
    };
  }
  const files = new Set(tracked);
  const screens: ScreenToRender[] = [];
  for (const { id, source } of [...listed].sort((a, b) =>
    a.source < b.source ? -1 : 1,
  )) {
    if (!files.has(source)) {
      return {
        problem: `${source}: the gallery lists a screen that is not a file of the commit`,
      };
    }
    const place = screenPlace(source);
    if (!place) {
      return {
        problem: `${source}: a screen's feature, file name and option must be lowercase letters, digits and hyphens`,
      };
    }
    if (id !== place.screen) {
      return {
        problem: `${source}: the file must export \`screen\`, a screen entry whose id is <feature>/<screen> from its path`,
      };
    }
    screens.push({ screen: place.screen, source, option: place.option });
  }
  return { screens };
}

/** The id and option a screen file's path gives, or null when a part is not a name. */
function screenPlace(
  source: string,
): { screen: string; option: ScreenOption | null } | null {
  const place = (feature: string, name: string, option: ScreenOption | null) =>
    [feature, name, option?.name ?? feature].every((n) => NAME.test(n))
      ? { screen: `${feature}/${name}`, option }
      : null;
  const top = SCREEN_FILE.exec(source);
  if (top) return place(top[1], top[2], null);
  const inOption = OPTION_SCREEN_FILE.exec(source);
  if (!inOption) return null;
  const [, path, feature, option, name] = inOption;
  return place(feature, name, { name: option, path });
}

// ---- File names inside a bundle ------------------------------------------------------------------

const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "") || "variant";

/** A gallery shot's file: the entry, the variant's place in its entry and its name. */
export const galleryShotFile = (component: string, index: number, variant: string) =>
  `shots/${component}/${String(index + 1).padStart(2, "0")}-${slug(variant)}.png`;

/** A screen render's file in the screens bundle: the entry's file without its suffix, and the render. */
export const screenShotFile = (source: string, render: string) =>
  `${source.replace(/\.screen\.tsx$/, "")}/${render}.png`;

// ---- Writing and checking a bundle ---------------------------------------------------------------

export type BundleManifest =
  | {
      foremanScreenshots: 2;
      kind: "gallery";
      commit: string;
      renderer?: Renderer;
      shots: GalleryShot[];
    }
  | {
      foremanScreenshots: 2;
      kind: "screens";
      commit: string;
      renderer?: Renderer;
      screens: ScreenShot[];
    };

/** A rendered gallery variant before it is written. */
export interface RenderedShot {
  component: string;
  variant: string;
  /** The variant's place in its entry, for its file name. */
  index: number;
  png: Uint8Array;
}

/** A rendered screen before it is written. */
export interface RenderedScreen extends ScreenToRender {
  render: string;
  png: Uint8Array;
}

export interface Bundle {
  manifest: BundleManifest;
  files: Map<string, Uint8Array>;
}

const size = (png: Uint8Array) => {
  const raster = pngCodec.decode(png);
  return { width: raster.width, height: raster.height };
};

/** Puts a PNG among the bundle's files and gives its manifest fields: file, SHA-256 and size. */
function addImage(files: Map<string, Uint8Array>, file: string, png: Uint8Array) {
  files.set(file, png);
  return { file, sha256: sha256(png), ...size(png) };
}

/**
 * The gallery bundle: each shot's PNG, with the version 2 manifest and, when given, the renderer
 * that drew it (ADR 0120 section 6.2). It copies no spec (D-552).
 */
export function galleryBundle(
  commit: string,
  shots: readonly RenderedShot[],
  renderer?: Renderer,
): Bundle {
  const files = new Map<string, Uint8Array>();
  const manifestShots: GalleryShot[] = shots.map((s) => ({
    component: s.component,
    variant: s.variant,
    ...addImage(files, galleryShotFile(s.component, s.index, s.variant), s.png),
  }));
  return {
    manifest: {
      foremanScreenshots: 2,
      kind: "gallery",
      commit,
      ...(renderer ? { renderer } : {}),
      shots: manifestShots,
    },
    files,
  };
}

/**
 * The screens bundle (ADR 0120 section 5): each screen render's PNG with its screen id, render
 * name and option, in the version 2 manifest, and, when given, the renderer that drew it.
 */
export function screensBundle(
  commit: string,
  screens: readonly RenderedScreen[],
  renderer?: Renderer,
): Bundle {
  const files = new Map<string, Uint8Array>();
  const manifestScreens: ScreenShot[] = screens.map((s) => ({
    screen: s.screen,
    render: s.render,
    option: s.option,
    ...addImage(files, screenShotFile(s.source, s.render), s.png),
  }));
  return {
    manifest: {
      foremanScreenshots: 2,
      kind: "screens",
      commit,
      ...(renderer ? { renderer } : {}),
      screens: manifestScreens,
    },
    files,
  };
}

/** Writes the bundle's files and `manifest.json` into an empty or new folder. */
export function writeBundle(dir: string, bundle: Bundle): void {
  mkdirSync(dir, { recursive: true });
  if (readdirSync(dir).length > 0) throw new Error(`${dir} is not empty`);
  for (const [file, bytes] of bundle.files) {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  }
  writeFileSync(join(dir, MANIFEST), `${JSON.stringify(bundle.manifest, null, 2)}\n`);
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => relative(dir, join(d.parentPath, d.name)).split(sep).join("/"))
    .sort();
}

export interface BundleSummary {
  kind: KitKind;
  /** Gallery shots or screen renders. */
  images: number;
  /** Gallery entries (gallery) or option folders with screens (screens). */
  extras: number;
}

/** One image a manifest names, with the name a message gives it. */
export interface ManifestImage {
  /**
   * A gallery shot as `<component> (<variant>)`, a screen render as `<screen id> (<render>)`,
   * followed by ` in <option folder>` for a screen in an option.
   */
  name: string;
  file: string;
  sha256: string;
  width: number;
  height: number;
}

/** Every image a manifest names, in its order. */
export function manifestImages(manifest: KitManifest): ManifestImage[] {
  const image = (
    name: string,
    i: { file: string; sha256: string; width: number; height: number },
  ) => ({ name, file: i.file, sha256: i.sha256, width: i.width, height: i.height });
  if (manifest.kind === "gallery") {
    return manifest.shots.map((s) => image(`${s.component} (${s.variant})`, s));
  }
  return manifest.screens.map((s) =>
    image(`${s.screen} (${s.render})${s.option ? ` in ${s.option.path}` : ""}`, s),
  );
}

/** The second count of a bundle's summary (`BundleSummary.extras`). */
function extrasOf(manifest: KitManifest): number {
  if (manifest.kind === "gallery") {
    return new Set(manifest.shots.map((s) => s.component)).size;
  }
  return new Set(manifest.screens.flatMap((s) => (s.option ? [s.option.path] : [])))
    .size;
}

/** A manifest the runner's reader took, as one of the kit's kinds, or null for another kind. */
export const kitManifest = (manifest: ScreenshotManifest): KitManifest | null =>
  manifest.kind === "gallery" || manifest.kind === "screens" ? manifest : null;

/**
 * Reads a written bundle back as the runner will: the manifest through the runner's strict check
 * for this commit and kind, every file it names present with its SHA-256, every PNG readable by
 * the runner's PNG reader at the size the manifest gives, and no file the manifest does not name.
 */
export function checkBundle(
  dir: string,
  commit: string,
  kind: KitKind,
): { summary: BundleSummary } | { problem: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8"));
  } catch {
    return { problem: "manifest.json is missing or not JSON" };
  }
  const read = readScreenshotManifest(raw, commit, kind);
  if ("problem" in read) return { problem: read.problem };
  const manifest = kitManifest(read.manifest);
  if (manifest === null) return { problem: "the manifest is of the other kind" };
  const images = manifestImages(manifest);
  const named = new Set<string>([MANIFEST]);
  for (const { file, sha256: hash } of images) {
    let bytes: Uint8Array;
    try {
      bytes = readFileSync(join(dir, file));
    } catch {
      return { problem: `the bundle has no file ${file}` };
    }
    if (sha256(bytes) !== hash)
      return { problem: `${file} does not match its SHA-256` };
    named.add(file);
  }
  for (const { file, width, height } of images) {
    let got: { width: number; height: number };
    try {
      got = size(readFileSync(join(dir, file)));
    } catch {
      return { problem: `${file} is not a PNG the runner can read` };
    }
    if (got.width !== width || got.height !== height) {
      return { problem: `${file} is not the size the manifest gives` };
    }
  }
  const extra = listFiles(dir).filter((f) => !named.has(f));
  if (extra.length > 0)
    return { problem: `the bundle has a file the manifest does not name: ${extra[0]}` };
  return {
    summary: { kind, images: images.length, extras: extrasOf(manifest) },
  };
}

// The plain parts of CI's render step for the screenshot bundles (D-242, D-255, D-275 point 1,
// D-281, ADR 0120): which option folders and screen entries to render, file names inside a bundle,
// the regions an option page marks, writing the bundle and checking it with the runner's own
// manifest check (src/core/visual-comparison.ts `readScreenshotManifest`) and PNG reader. The
// browser part is in scripts/render-screenshots.ts. Problems are fixed text plus the repository
// path they concern.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import { pngCodec } from "../../src/adapters/screenshots/png.ts";
import {
  MANIFEST,
  readScreenshotManifest,
  regionFromMarker,
  type BundleKind,
  type GalleryShot,
  type OptionRegion,
  type OptionShot,
  type Renderer,
  type ScreenOption,
  type ScreenShot,
  type ScreenshotManifest,
  type SpecFile,
} from "../../src/core/screenshot-manifest.ts";
import type { Region } from "../../src/core/visual-diff.ts";

export const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

// ---- Option folders ------------------------------------------------------------------------------

/** An option folder `design/<area>/<feature>/options/<name>` and the file under it. */
const OPTION_FILE = /^(design\/[^/]+\/[^/]+\/options\/([^/]+))\/./;
/** Option names as the runner's manifest check takes them. */
const OPTION_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** The page CI renders in each option folder. */
export const OPTION_PAGE = "index.html";
/** A screen entry in an option folder, from the folder (ADR 0120 sections 3 and 4). */
const OPTION_FOLDER_SCREEN = /^screens\/[^/]+\.screen\.tsx$/;

export interface OptionFolder {
  option: string;
  path: string;
}

/**
 * The option folders to render, from the commit's tracked files. With `changed` (the files the
 * pull request changes), only folders with a changed file under them. A folder with screen entries
 * under its `screens/` and no `index.html` is an option made of screens only: the `screens` bundle
 * renders it, so it is left out here (ADR 0120, D-545). A folder whose name the manifest would
 * refuse, a folder with neither `index.html` nor a screen entry, or two folders of the same option
 * name are problems, so the step fails instead of writing a bundle the runner refuses.
 */
export function optionFolders(
  tracked: readonly string[],
  changed?: readonly string[],
): { folders: OptionFolder[] } | { problem: string } {
  const found = listOptionFolders(tracked, changed);
  if ("problem" in found) return found;
  const names = new Set(found.folders.map((f) => f.option));
  if (names.size !== found.folders.length) {
    return { problem: "two option folders in this pull request have the same name" };
  }
  return found;
}

/**
 * Every option folder tracked at the commit, for the `head-options` bundle the visual comparison
 * reads (D-281). After a feature's spec step only its approved option's folder stays (D-253), so
 * this is one folder per designed feature plus the options of features still being explored.
 * Option names repeat across features, so folders are told apart by path, not by name. A folder of
 * screens only is left out, as for `options`. A folder whose name the manifest would refuse, or one
 * with neither `index.html` nor a screen entry, is a problem.
 */
export function headOptionFolders(
  tracked: readonly string[],
): { folders: OptionFolder[] } | { problem: string } {
  return listOptionFolders(tracked);
}

function listOptionFolders(
  tracked: readonly string[],
  changed?: readonly string[],
): { folders: OptionFolder[] } | { problem: string } {
  const files = new Map<string, Set<string>>();
  for (const file of tracked) {
    const m = OPTION_FILE.exec(file);
    if (!m) continue;
    const folder = m[1] as string;
    const set = files.get(folder) ?? new Set<string>();
    set.add(file.slice(folder.length + 1));
    files.set(folder, set);
  }
  const touched = (folder: string) =>
    changed === undefined || changed.some((f) => f.startsWith(`${folder}/`));
  const folders: OptionFolder[] = [];
  for (const [path, inside] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!touched(path)) continue;
    const option = path.slice(path.lastIndexOf("/") + 1);
    if (!OPTION_NAME.test(option)) {
      return {
        problem: `${path}: an option folder's name must be lowercase letters, digits and hyphens`,
      };
    }
    if (!inside.has(OPTION_PAGE)) {
      // An option of screens only is rendered in the `screens` bundle (ADR 0120, D-545).
      if ([...inside].some((file) => OPTION_FOLDER_SCREEN.test(file))) continue;
      return {
        problem: `${path}: an option folder has no ${OPTION_PAGE} and no screen entry to render`,
      };
    }
    folders.push({ option, path });
  }
  return { folders };
}

// ---- Screen entries ------------------------------------------------------------------------------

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
    [feature, name, option?.name ?? feature].every((n) => OPTION_NAME.test(n))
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

/** A spec file's copy in the gallery bundle. */
export const specFile = (specPath: string) => `specs/${specPath}`;

/** An option page's file in the options bundle. */
export const optionPageFile = (path: string) => `pages/${path}.png`;

/** A screen render's file in the screens bundle: the entry's file without its suffix, and the render. */
export const screenShotFile = (source: string, render: string) =>
  `${source.replace(/\.screen\.tsx$/, "")}/${render}.png`;

// ---- Regions -------------------------------------------------------------------------------------

/** One element of an option page with a `data-component` attribute, as the browser reports it. */
export interface MarkedElement {
  attributes: Record<string, string | undefined>;
  /** Its box on the whole page, in CSS pixels, before rounding. */
  box: Region;
}

/**
 * The regions an option page marks (D-255), on a page of the given size. Each box is rounded out to
 * whole pixels and kept inside the page. A page often shows a component more than once, such as
 * each message of a conversation, so the first copy of each component and variant with a visible
 * box is its region and the other copies are left out (D-533). A marker with a bad name, or a
 * component and variant with no copy that has a visible box, is a problem, so the step fails.
 */
export function optionRegions(
  marked: readonly MarkedElement[],
  page: { width: number; height: number },
): { regions: OptionRegion[] } | { problem: string } {
  const regions: OptionRegion[] = [];
  const kept = new Set<string>();
  const unseen = new Map<string, string>();
  for (const { attributes, box } of marked) {
    const x0 = Math.max(0, Math.floor(box.x));
    const y0 = Math.max(0, Math.floor(box.y));
    const x1 = Math.min(page.width, Math.ceil(box.x + box.width));
    const y1 = Math.min(page.height, Math.ceil(box.y + box.height));
    const rounded = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    const region = regionFromMarker(attributes, rounded);
    if (!region) {
      return {
        problem:
          "a data-component or data-variant marker is not a gallery name (lowercase letters, digits and hyphens for the component)",
      };
    }
    const key = `${region.component}\n${region.variant ?? ""}`;
    if (kept.has(key)) continue;
    if (rounded.width < 1 || rounded.height < 1) {
      unseen.set(key, region.component);
      continue;
    }
    kept.add(key);
    unseen.delete(key);
    regions.push(region);
  }
  const [hidden] = unseen.values();
  if (hidden !== undefined) {
    return { problem: `the marked component ${hidden} has no visible box on the page` };
  }
  return { regions };
}

// ---- Writing and checking a bundle ---------------------------------------------------------------

export type BundleManifest =
  | {
      foremanScreenshots: 1;
      kind: "gallery";
      commit: string;
      renderer?: Renderer;
      shots: GalleryShot[];
      specs: SpecFile[];
    }
  | {
      foremanScreenshots: 1;
      kind: "options" | "head-options";
      commit: string;
      renderer?: Renderer;
      options: OptionShot[];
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
  specPath: string;
  png: Uint8Array;
}

/** A rendered option page before it is written. */
export interface RenderedOption extends OptionFolder {
  png: Uint8Array;
  regions: OptionRegion[];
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
 * The gallery bundle: each shot's PNG and each spec file once, with the version 1 manifest and,
 * when given, the renderer that drew it (ADR 0120 section 6.2).
 */
export function galleryBundle(
  commit: string,
  shots: readonly RenderedShot[],
  specs: ReadonlyMap<string, Uint8Array>,
  renderer?: Renderer,
): Bundle {
  const files = new Map<string, Uint8Array>();
  const manifestShots: GalleryShot[] = shots.map((s) => ({
    component: s.component,
    variant: s.variant,
    ...addImage(files, galleryShotFile(s.component, s.index, s.variant), s.png),
    specPath: s.specPath,
  }));
  const manifestSpecs: SpecFile[] = [...specs].map(([path, bytes]) => {
    const file = specFile(path);
    files.set(file, bytes);
    return { path, file, sha256: sha256(bytes) };
  });
  return {
    manifest: {
      foremanScreenshots: 1,
      kind: "gallery",
      commit,
      ...(renderer ? { renderer } : {}),
      shots: manifestShots,
      specs: manifestSpecs,
    },
    files,
  };
}

/**
 * The options bundle, or with `kind` the `head-options` bundle (D-281): each option page's PNG
 * and the regions it marks, and, when given, the renderer that drew it. The file is named by the
 * folder, so two features' options of one name never share a file.
 */
export function optionsBundle(
  commit: string,
  options: readonly RenderedOption[],
  kind: "options" | "head-options" = "options",
  renderer?: Renderer,
): Bundle {
  const files = new Map<string, Uint8Array>();
  const manifestOptions: OptionShot[] = options.map((o) => ({
    option: o.option,
    path: o.path,
    ...addImage(files, optionPageFile(o.path), o.png),
    regions: o.regions,
  }));
  return {
    manifest: {
      foremanScreenshots: 1,
      kind,
      commit,
      ...(renderer ? { renderer } : {}),
      options: manifestOptions,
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
  kind: BundleKind;
  /** Gallery shots, option pages or screen renders. */
  images: number;
  /** Spec files (gallery), marked regions (options) or option folders with screens (screens). */
  extras: number;
}

/** One image a manifest names, with the name a message gives it. */
export interface ManifestImage {
  /**
   * A gallery shot as `<component> (<variant>)`, an option page by its folder, a screen render as
   * `<screen id> (<render>)`, followed by ` in <option folder>` for a screen in an option.
   */
  name: string;
  file: string;
  sha256: string;
  width: number;
  height: number;
}

/** Every image a manifest names, in its order. */
export function manifestImages(manifest: ScreenshotManifest): ManifestImage[] {
  const image = (
    name: string,
    i: { file: string; sha256: string; width: number; height: number },
  ) => ({ name, file: i.file, sha256: i.sha256, width: i.width, height: i.height });
  switch (manifest.kind) {
    case "gallery":
      return manifest.shots.map((s) => image(`${s.component} (${s.variant})`, s));
    case "screens":
      return manifest.screens.map((s) =>
        image(`${s.screen} (${s.render})${s.option ? ` in ${s.option.path}` : ""}`, s),
      );
    default:
      return manifest.options.map((o) => image(o.path, o));
  }
}

/** The second count of a bundle's summary (`BundleSummary.extras`). */
function extrasOf(manifest: ScreenshotManifest): number {
  switch (manifest.kind) {
    case "gallery":
      return manifest.specs.length;
    case "screens": {
      const options = manifest.screens.flatMap((s) =>
        s.option ? [s.option.path] : [],
      );
      return new Set(options).size;
    }
    default:
      return manifest.options.reduce((n, o) => n + o.regions.length, 0);
  }
}

/**
 * Reads a written bundle back as the runner will: the manifest through the runner's strict check
 * for this commit and kind, every file it names present with its SHA-256, every PNG readable by
 * the runner's PNG reader at the size the manifest gives, and no file the manifest does not name.
 */
export function checkBundle(
  dir: string,
  commit: string,
  kind: BundleKind,
): { summary: BundleSummary } | { problem: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8"));
  } catch {
    return { problem: "manifest.json is missing or not JSON" };
  }
  const read = readScreenshotManifest(raw, commit, kind);
  if ("problem" in read) return { problem: read.problem };
  const manifest = read.manifest;
  const images = manifestImages(manifest);
  const others = manifest.kind === "gallery" ? manifest.specs : [];
  const named = new Set<string>([MANIFEST]);
  for (const { file, sha256: hash } of [...images, ...others]) {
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

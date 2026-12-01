// The screenshot manifest (D-242, D-243, D-255, D-281): what CI's render step writes beside the
// PNGs of each screenshot bundle, `manifest.json`, and the strict reader the runner checks it with.
// One contract for both sides: the runner's visual comparison, option capture and the Council's
// visual call read bundles with `readScreenshotManifest` (./visual-comparison.ts re-exports it),
// and the render step that writes them (scripts/render-screenshots.ts,
// scripts/lib/screenshot-bundle.ts) builds its regions with `regionFromMarker` and checks what it
// wrote with the same reader.
//
// Self-contained on purpose: it imports only a type, so a project's copy of the render step needs
// this file and none of the runner's. Plain logic; problems are fixed text and never quote a file
// or a value.
import type { Region } from "./visual-diff.ts";

/** The manifest's file name in every bundle. */
export const MANIFEST = "manifest.json";

/** A gallery component variant, rendered at the PR head. */
export interface GalleryShot {
  /** The gallery entry id, as `spec_paths.components` names it. */
  component: string;
  /** The gallery variant name. */
  variant: string;
  /** The PNG's path inside the bundle. */
  file: string;
  sha256: string;
  width: number;
  height: number;
  /** The spec the gallery entry links (`specPath`), for example `design/<area>/<feature>/spec.md`. */
  specPath: string;
}

/**
 * Where a component sits in an option page (D-255). The option page wraps each component in an
 * element marked `data-component="<name>"` and, where it has variants, `data-variant="<name>"`
 * (the Designer's exploring rule); the screenshot step records each marked element's box, with
 * `component` from `data-component` and `variant` from `data-variant`, or null when the element
 * has none, which means any variant of it. The names are the gallery's: the component as the spec
 * lists it, and the variant as its gallery entry names it.
 */
export interface OptionRegion extends Region {
  component: string;
  variant: string | null;
}

/** The option page's marker attributes (D-255) and the region field each one fills. */
export const OPTION_MARKERS = {
  component: "data-component",
  variant: "data-variant",
} as const;

/**
 * One marked element of an option page as a manifest region (D-255): its `data-component` and
 * `data-variant` values and its box on the page. Null when the element is not a component marker
 * or a value is not a name the gallery could use, so a bad marker never becomes a region. CI's
 * render step (scripts/render-screenshots.ts) builds the manifest's regions with it.
 */
export function regionFromMarker(
  attributes: Readonly<Record<string, string | undefined>>,
  box: Region,
): OptionRegion | null {
  const component = attributes[OPTION_MARKERS.component];
  const variant = attributes[OPTION_MARKERS.variant];
  if (!text(component, COMPONENT)) return null;
  if (variant !== undefined && !text(variant, VARIANT)) return null;
  return { component, variant: variant ?? null, ...box };
}

/** One exploration option page (D-243), rendered from `design/<area>/<feature>/options/<name>/`. */
export interface OptionShot {
  option: string;
  /** The option's folder, `design/<area>/<feature>/options/<name>` (D-243). */
  path: string;
  file: string;
  sha256: string;
  width: number;
  height: number;
  /** The components the page marks, with their boxes. Empty when it marks none. */
  regions: OptionRegion[];
}

/** A spec file copied into the gallery bundle, so the runner reads it at the same commit. */
export interface SpecFile {
  path: string;
  file: string;
  sha256: string;
}

/**
 * The bundle kinds. `options`: the option folders a pull request changes, rendered at its head, for
 * option capture and the Council's visual call. `head-options`: every option folder at the head,
 * rendered in the same job as the gallery, for the visual comparison (D-281). Option names repeat
 * across features, so a `head-options` manifest is unique by folder, not by name.
 */
export type ScreenshotManifest =
  | { kind: "gallery"; commit: string; shots: GalleryShot[]; specs: SpecFile[] }
  | { kind: "options" | "head-options"; commit: string; options: OptionShot[] };

export type BundleKind = ScreenshotManifest["kind"];

const COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const COMPONENT = /^[a-z0-9][a-z0-9-]{0,63}$/;
const OPTION = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VARIANT = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
const FILE = /^(?!.*\.\.)[A-Za-z0-9_][A-Za-z0-9._/-]{0,299}$/;
const SPEC_PATH = /^design\/(?!.*\.\.)[A-Za-z0-9._/-]{1,280}\.md$/;
const OPTION_PATH =
  /^design\/(?!.*\.\.)[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\/options\/[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_SIDE = 8000;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length &&
  keys.every((k) => Object.hasOwn(value, k));
const side = (value: unknown): value is number =>
  Number.isSafeInteger(value) &&
  (value as number) >= 1 &&
  (value as number) <= MAX_SIDE;
const text = (value: unknown, pattern: RegExp): value is string =>
  typeof value === "string" && pattern.test(value);

function readRegion(
  value: unknown,
  width: number,
  height: number,
): OptionRegion | null {
  if (
    !isObject(value) ||
    !exactKeys(value, ["component", "variant", "x", "y", "width", "height"])
  ) {
    return null;
  }
  const { component, variant, x, y } = value;
  if (!text(component, COMPONENT)) return null;
  if (variant !== null && !text(variant, VARIANT)) return null;
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return null;
  if (!side(value.width) || !side(value.height)) return null;
  const box = {
    x: x as number,
    y: y as number,
    width: value.width,
    height: value.height,
  };
  if (
    box.x < 0 ||
    box.y < 0 ||
    box.x + box.width > width ||
    box.y + box.height > height
  ) {
    return null;
  }
  return { component, variant, ...box };
}

/**
 * The manifest's field rules, shared with the runner's reader of a captured option's `screenshot`
 * evidence, which records an option entry's fields (./visual-comparison.ts `readOptionScreenshot`),
 * so both read an option, its file, hash, folder, size and regions the same way.
 */
export const MANIFEST_FIELDS = {
  isObject,
  side,
  text,
  readRegion,
  patterns: { OPTION, FILE, SHA256, OPTION_PATH },
} as const;

/**
 * Reads a bundle's manifest for one commit and kind. Strict: an unknown field, a wrong commit, a
 * bad name or path, a duplicate, a region outside its page, all refuse. Problems are fixed text.
 */
export function readScreenshotManifest(
  value: unknown,
  commit: string,
  kind: BundleKind,
): { manifest: ScreenshotManifest } | { problem: string } {
  const listKey = kind === "gallery" ? "shots" : "options";
  const keys =
    kind === "gallery"
      ? ["foremanScreenshots", "kind", "commit", "shots", "specs"]
      : ["foremanScreenshots", "kind", "commit", "options"];
  if (!isObject(value) || !exactKeys(value, keys) || value.foremanScreenshots !== 1) {
    return { problem: "the manifest is not version 1 of the screenshot manifest" };
  }
  if (value.kind !== kind) return { problem: "the manifest is of the other kind" };
  if (!text(value.commit, COMMIT) || value.commit !== commit) {
    return { problem: "the manifest names another commit" };
  }
  const list = value[listKey];
  if (!Array.isArray(list) || list.length === 0) {
    return { problem: "the manifest lists no screenshots" };
  }
  if (kind === "options" || kind === "head-options") {
    const options: OptionShot[] = [];
    for (const raw of list) {
      if (
        !isObject(raw) ||
        !exactKeys(raw, [
          "option",
          "path",
          "file",
          "sha256",
          "width",
          "height",
          "regions",
        ])
      ) {
        return { problem: "an option entry has the wrong fields" };
      }
      if (
        !text(raw.option, OPTION) ||
        !text(raw.file, FILE) ||
        !text(raw.sha256, SHA256)
      ) {
        return { problem: "an option entry has a bad name, file or hash" };
      }
      if (
        !text(raw.path, OPTION_PATH) ||
        !raw.path.endsWith(`/options/${raw.option}`)
      ) {
        return { problem: "an option entry's folder is not its options folder" };
      }
      if (!side(raw.width) || !side(raw.height) || !Array.isArray(raw.regions)) {
        return { problem: "an option entry has a bad size or region list" };
      }
      const regions: OptionRegion[] = [];
      for (const r of raw.regions) {
        const region = readRegion(r, raw.width, raw.height);
        if (!region)
          return { problem: "an option region is malformed or outside its page" };
        regions.push(region);
      }
      const keysSeen = new Set(
        regions.map((r) => `${r.component}\n${r.variant ?? ""}`),
      );
      if (keysSeen.size !== regions.length)
        return { problem: "an option marks a component twice" };
      options.push({
        option: raw.option,
        path: raw.path,
        file: raw.file,
        sha256: raw.sha256,
        width: raw.width,
        height: raw.height,
        regions,
      });
    }
    const unique =
      kind === "options" ? (o: OptionShot) => o.option : (o: OptionShot) => o.path;
    if (new Set(options.map(unique)).size !== options.length) {
      return { problem: "the manifest lists an option twice" };
    }
    return { manifest: { kind, commit, options } };
  }
  const shots: GalleryShot[] = [];
  for (const raw of list) {
    if (
      !isObject(raw) ||
      !exactKeys(raw, [
        "component",
        "variant",
        "file",
        "sha256",
        "width",
        "height",
        "specPath",
      ])
    ) {
      return { problem: "a gallery entry has the wrong fields" };
    }
    if (!text(raw.component, COMPONENT) || !text(raw.variant, VARIANT)) {
      return { problem: "a gallery entry has a bad component or variant name" };
    }
    if (
      !text(raw.file, FILE) ||
      !text(raw.sha256, SHA256) ||
      !text(raw.specPath, SPEC_PATH)
    ) {
      return { problem: "a gallery entry has a bad file, hash or spec path" };
    }
    if (!side(raw.width) || !side(raw.height))
      return { problem: "a gallery entry has a bad size" };
    shots.push({
      component: raw.component,
      variant: raw.variant,
      file: raw.file,
      sha256: raw.sha256,
      width: raw.width,
      height: raw.height,
      specPath: raw.specPath,
    });
  }
  if (new Set(shots.map((s) => `${s.component}\n${s.variant}`)).size !== shots.length) {
    return { problem: "the manifest lists a component variant twice" };
  }
  const specs: SpecFile[] = [];
  if (!Array.isArray(value.specs))
    return { problem: "the manifest's spec list is malformed" };
  for (const raw of value.specs) {
    if (!isObject(raw) || !exactKeys(raw, ["path", "file", "sha256"])) {
      return { problem: "a spec entry has the wrong fields" };
    }
    if (
      !text(raw.path, SPEC_PATH) ||
      !text(raw.file, FILE) ||
      !text(raw.sha256, SHA256)
    ) {
      return { problem: "a spec entry has a bad path, file or hash" };
    }
    specs.push({ path: raw.path, file: raw.file, sha256: raw.sha256 });
  }
  return { manifest: { kind, commit, shots, specs } };
}

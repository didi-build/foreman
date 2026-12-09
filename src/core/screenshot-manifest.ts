// The screenshot manifest (D-242, D-243, D-255, D-281): what CI's render step writes beside the
// PNGs of each screenshot bundle, `manifest.json`, and the strict reader the runner checks it with.
// One contract for both sides: the runner's visual comparison, option capture and the Council's
// visual call read bundles with `readScreenshotManifest` (./visual-comparison.ts re-exports it),
// and the render step that writes them (scripts/render-screenshots.ts,
// scripts/lib/screenshot-bundle.ts) builds its regions with `regionFromMarker` and checks what it
// wrote with the same reader.
//
// The gallery, options and head-options bundles are version 1, as the deployed runner reads them.
// The screens bundle (ADR 0120 sections 4 to 6) is version 2: one entry per screen and render, for
// option capture and the screen lock of later slices, which compute each image's raster
// fingerprint themselves from the PNG (`rasterFingerprint`), so the manifest carries none.
//
// Self-contained on purpose: it imports only a type and Node's crypto, so a project's copy of the
// render step needs this file and none of the runner's. Plain logic; problems are fixed text and
// never quote a file or a value.
import { createHash } from "node:crypto";

import type { Raster, Region } from "./visual-diff.ts";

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

/**
 * One render of one screen entry (ADR 0120 sections 4 and 6.1), from the `screens` bundle. A
 * screen entry is a `screens/<feature>/<screen>.screen.tsx` file, or while exploring an option
 * folder's `screens/<screen>.screen.tsx`; it keeps its id when it moves between them.
 */
export interface ScreenShot {
  /** The screen entry's id, `<feature>/<screen>`. */
  screen: string;
  /** The render's name: `phone` (375 px wide, the full page's height, light mode, scale 1). */
  render: string;
  /** The exploration option whose folder holds the screen, or null for one under `screens/`. */
  option: ScreenOption | null;
  /** The PNG's path inside the bundle. */
  file: string;
  sha256: string;
  width: number;
  height: number;
}

/** The exploration option a screen entry sits in. */
export interface ScreenOption {
  /** The option's name, as Didi's pick names it. */
  name: string;
  /** Its folder, `design/<area>/<feature>/options/<name>`, of the screen id's feature. */
  path: string;
}

/** A spec file copied into the gallery bundle, so the runner reads it at the same commit. */
export interface SpecFile {
  path: string;
  file: string;
  sha256: string;
}

/**
 * The renderer that drew a bundle (ADR 0120 section 6.2, D-540). CI's render step writes it; the
 * runner does not read it yet. A later slice refuses a lock whose renderer differs from its
 * baseline's. Optional in the manifest, so a bundle written before it existed still reads.
 */
export interface Renderer {
  /**
   * The container image the render step ran in, pinned by digest
   * (`<name>:<tag>@sha256:<64 hex>`), from the workflow's `RENDERER_IMAGE`. Null for a render
   * outside CI's pinned container, such as a local run.
   */
  image: string | null;
  /** The browser's version as Playwright reports it, for example `159.0.8154.6`. */
  browser: string;
}

/**
 * The bundle kinds. `options`: the option folders a pull request changes, rendered at its head, for
 * option capture and the Council's visual call. `head-options`: every option folder at the head,
 * rendered in the same job as the gallery, for the visual comparison (D-281). Option names repeat
 * across features, so a `head-options` manifest is unique by folder, not by name. `screens`: every
 * screen entry at the head, under `screens/` and in option folders (ADR 0120), unique by option
 * folder, screen and render.
 */
export type ScreenshotManifest =
  | {
      kind: "gallery";
      commit: string;
      renderer?: Renderer;
      shots: GalleryShot[];
      specs: SpecFile[];
    }
  | {
      kind: "options" | "head-options";
      commit: string;
      renderer?: Renderer;
      options: OptionShot[];
    }
  | {
      kind: "screens";
      commit: string;
      renderer?: Renderer;
      screens: ScreenShot[];
    };

export type BundleKind = ScreenshotManifest["kind"];

/**
 * Each kind's manifest version (`foremanScreenshots`). The old kinds stay at 1, which the deployed
 * runner reads strictly; `screens` is 2 (ADR 0120), so a version 1 reader never takes it for one of
 * its own.
 */
export const MANIFEST_VERSIONS = {
  gallery: 1,
  options: 1,
  "head-options": 1,
  screens: 2,
} as const satisfies Record<BundleKind, number>;

const COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const COMPONENT = /^[a-z0-9][a-z0-9-]{0,63}$/;
const OPTION = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VARIANT = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
const FILE = /^(?!.*\.\.)[A-Za-z0-9_][A-Za-z0-9._/-]{0,299}$/;
const SPEC_PATH = /^design\/(?!.*\.\.)[A-Za-z0-9._/-]{1,280}\.md$/;
const OPTION_PATH =
  /^design\/(?!.*\.\.)[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\/options\/[a-z0-9][a-z0-9-]{0,63}$/;
const SCREEN_ID = /^[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9-]{0,63}$/;
const RENDER = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** `design/<area>/<feature>/options/<name>`, exactly the option folder the render step finds. */
const SCREEN_OPTION_PATH =
  /^design\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[a-z0-9][a-z0-9-]{0,63}\/options\/[a-z0-9][a-z0-9-]{0,63}$/;
const PINNED_IMAGE =
  /^[a-z0-9][a-z0-9._/-]{0,199}(?::[A-Za-z0-9_][A-Za-z0-9._-]{0,127})?@sha256:[0-9a-f]{64}$/;
const BROWSER_VERSION = /^[0-9]{1,6}(?:\.[0-9]{1,6}){0,3}$/;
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

/** Whether a value names a container image pinned by digest, as `Renderer.image` takes it. */
export const isPinnedImage = (value: unknown): value is string =>
  text(value, PINNED_IMAGE);

/** A manifest's `renderer`, or null when it is malformed. */
export function readRenderer(value: unknown): Renderer | null {
  if (!isObject(value) || !exactKeys(value, ["image", "browser"])) return null;
  const { image, browser } = value;
  if (image !== null && !isPinnedImage(image)) return null;
  if (!text(browser, BROWSER_VERSION)) return null;
  return { image, browser };
}

/**
 * A raster's fingerprint (ADR 0120 section 5): SHA-256 over its width and its height, each as
 * 4 bytes big-endian, then its RGBA bytes row by row. Two images have the same fingerprint exactly
 * when they have the same size and every pixel is the same, whatever wrote the PNG. CI's
 * determinism check compares renders with it (scripts/compare-renders.ts).
 */
export function rasterFingerprint(raster: Raster): string {
  const size = new Uint8Array(8);
  const view = new DataView(size.buffer);
  view.setUint32(0, raster.width);
  view.setUint32(4, raster.height);
  return createHash("sha256").update(size).update(raster.data).digest("hex");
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
 * The fields every manifest starts with: the kind's version, the kind, the commit and the optional
 * renderer, beside exactly the given lists and nothing else. Gives the manifest's fields, its
 * renderer and its first list, which must not be empty.
 */
function readHeader(
  value: unknown,
  commit: string,
  kind: BundleKind,
  lists: readonly [string, ...string[]],
):
  | {
      fields: Record<string, unknown>;
      rendered: { renderer?: Renderer };
      list: unknown[];
    }
  | { problem: string } {
  const version = MANIFEST_VERSIONS[kind];
  const required = ["foremanScreenshots", "kind", "commit", ...lists];
  const hasRenderer = isObject(value) && Object.hasOwn(value, "renderer");
  const keys = hasRenderer ? [...required, "renderer"] : required;
  if (
    !isObject(value) ||
    !exactKeys(value, keys) ||
    value.foremanScreenshots !== version
  ) {
    return {
      problem: `the manifest is not version ${version} of the screenshot manifest`,
    };
  }
  if (value.kind !== kind) return { problem: "the manifest is of the other kind" };
  if (!text(value.commit, COMMIT) || value.commit !== commit) {
    return { problem: "the manifest names another commit" };
  }
  const renderer = hasRenderer ? readRenderer(value.renderer) : undefined;
  if (renderer === null) return { problem: "the manifest's renderer is malformed" };
  const list = value[lists[0]];
  if (!Array.isArray(list) || list.length === 0) {
    return { problem: "the manifest lists no screenshots" };
  }
  return { fields: value, rendered: renderer ? { renderer } : {}, list };
}

/**
 * Reads a bundle's manifest for one commit and kind. Strict: an unknown field, a wrong version or
 * commit, a bad name or path, a duplicate, a region outside its page, a malformed renderer, all
 * refuse. The renderer is the one optional field. Problems are fixed text.
 */
export function readScreenshotManifest(
  value: unknown,
  commit: string,
  kind: BundleKind,
): { manifest: ScreenshotManifest } | { problem: string } {
  if (kind === "screens") return readScreensManifest(value, commit);
  const header = readHeader(
    value,
    commit,
    kind,
    kind === "gallery" ? ["shots", "specs"] : ["options"],
  );
  if ("problem" in header) return header;
  const { rendered, list } = header;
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
    return { manifest: { kind, commit, ...rendered, options } };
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
  const specList = header.fields.specs;
  if (!Array.isArray(specList))
    return { problem: "the manifest's spec list is malformed" };
  for (const raw of specList) {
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
  return { manifest: { kind, commit, ...rendered, shots, specs } };
}

/** A screen entry's option, or null when it is malformed or not an options folder of its feature. */
function readScreenOption(value: unknown, screen: string): ScreenOption | null {
  if (!isObject(value) || !exactKeys(value, ["name", "path"])) return null;
  const { name, path } = value;
  if (!text(name, OPTION) || !text(path, SCREEN_OPTION_PATH)) return null;
  const [, , feature, , folder] = path.split("/");
  if (folder !== name || feature !== screen.slice(0, screen.indexOf("/"))) return null;
  return { name, path };
}

/** The `screens` manifest, version 2 (ADR 0120 section 5): one entry per screen and render. */
function readScreensManifest(
  value: unknown,
  commit: string,
): { manifest: ScreenshotManifest } | { problem: string } {
  const header = readHeader(value, commit, "screens", ["screens"]);
  if ("problem" in header) return header;
  const screens: ScreenShot[] = [];
  for (const raw of header.list) {
    if (
      !isObject(raw) ||
      !exactKeys(raw, [
        "screen",
        "render",
        "option",
        "file",
        "sha256",
        "width",
        "height",
      ])
    ) {
      return { problem: "a screen entry has the wrong fields" };
    }
    if (
      !text(raw.screen, SCREEN_ID) ||
      !text(raw.render, RENDER) ||
      !text(raw.file, FILE) ||
      !text(raw.sha256, SHA256)
    ) {
      return {
        problem: "a screen entry has a bad screen id, render name, file or hash",
      };
    }
    const option =
      raw.option === null ? null : readScreenOption(raw.option, raw.screen);
    if (raw.option !== null && option === null) {
      return {
        problem:
          "a screen entry's option is malformed or not an options folder of its feature",
      };
    }
    if (!side(raw.width) || !side(raw.height))
      return { problem: "a screen entry has a bad size" };
    screens.push({
      screen: raw.screen,
      render: raw.render,
      option,
      file: raw.file,
      sha256: raw.sha256,
      width: raw.width,
      height: raw.height,
    });
  }
  const key = (s: ScreenShot) => `${s.option?.path ?? ""}\n${s.screen}\n${s.render}`;
  if (new Set(screens.map(key)).size !== screens.length) {
    return { problem: "the manifest lists a screen's render twice" };
  }
  return { manifest: { kind: "screens", commit, ...header.rendered, screens } };
}

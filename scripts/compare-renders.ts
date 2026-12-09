// CI's determinism check for the screenshot bundles (ADR 0120 slice 1, D-540). It proves that the
// same commit renders to the same pixels every time in the pinned renderer, before anything
// depends on it: the Screenshots workflow renders the gallery three times in one job and once more
// in a second job on a fresh machine, and this script compares them.
//
// Each source is a bundle folder, read with the runner's own check (scripts/lib/screenshot-bundle.ts
// `checkBundle`), or a fingerprint file an earlier run wrote with --out. Every image is fingerprinted
// from its decoded pixels with the repository's PNG reader (src/adapters/screenshots/png.ts) and
// `rasterFingerprint` (src/core/screenshot-manifest.ts): SHA-256 over width, height and the RGBA
// bytes. Every source must match the first: the same renderer and, for every shot, the same size
// and fingerprint, with no shot missing or extra. The first difference fails the step and names the
// shot. No tolerance.
//
// Usage:
//   node scripts/compare-renders.ts --kind gallery|options|head-options --commit <sha>
//     [--out <fingerprint file>] <source> <source> [<source> ...]
//
// --out writes the first source's fingerprints, once every source matches, for a later job.
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { pngCodec } from "../src/adapters/screenshots/png.ts";
import {
  MANIFEST,
  rasterFingerprint,
  readRenderer,
  readScreenshotManifest,
  type BundleKind,
  type Renderer,
} from "../src/core/screenshot-manifest.ts";
import { checkBundle } from "./lib/screenshot-bundle.ts";

/** One image of a render: its name, its size and its fingerprint. */
export interface ShotFingerprint {
  /** A gallery shot as `<component> (<variant>)`; an option page by its folder. */
  shot: string;
  width: number;
  height: number;
  fingerprint: string;
}

/** A render's fingerprints, as --out writes them. */
export interface Fingerprints {
  foremanRenderFingerprints: 1;
  commit: string;
  kind: BundleKind;
  /** The manifest's renderer, or null when the bundle records none. */
  renderer: Renderer | null;
  shots: ShotFingerprint[];
}

const COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const SHOT = /^[A-Za-z0-9][A-Za-z0-9 ._/()-]{0,399}$/;
const MAX_SIDE = 8000;
const KINDS: readonly BundleKind[] = ["gallery", "options", "head-options"];

class CompareError extends Error {}

/**
 * The fingerprints of a bundle folder at a commit, after the runner's own check of the whole
 * bundle (every file present with its SHA-256, readable at its size, nothing extra).
 */
export function bundleFingerprints(
  dir: string,
  commit: string,
  kind: BundleKind,
): { fingerprints: Fingerprints } | { problem: string } {
  const checked = checkBundle(dir, commit, kind);
  if ("problem" in checked) return checked;
  const read = readScreenshotManifest(
    JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")),
    commit,
    kind,
  );
  if ("problem" in read) return read;
  const manifest = read.manifest;
  const images =
    manifest.kind === "gallery"
      ? manifest.shots.map((s) => ({
          shot: `${s.component} (${s.variant})`,
          file: s.file,
        }))
      : manifest.options.map((o) => ({ shot: o.path, file: o.file }));
  const shots = images.map(({ shot, file }) => {
    const raster = pngCodec.decode(readFileSync(join(dir, file)));
    return {
      shot,
      width: raster.width,
      height: raster.height,
      fingerprint: rasterFingerprint(raster),
    };
  });
  return {
    fingerprints: {
      foremanRenderFingerprints: 1,
      commit,
      kind,
      renderer: manifest.renderer ?? null,
      shots,
    },
  };
}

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

/** Reads a fingerprint file for one commit and kind. Strict; problems are fixed text. */
export function readFingerprints(
  value: unknown,
  commit: string,
  kind: BundleKind,
): { fingerprints: Fingerprints } | { problem: string } {
  if (
    !isObject(value) ||
    !exactKeys(value, [
      "foremanRenderFingerprints",
      "commit",
      "kind",
      "renderer",
      "shots",
    ]) ||
    value.foremanRenderFingerprints !== 1
  ) {
    return { problem: "the fingerprint file is not version 1" };
  }
  if (!text(value.commit, COMMIT) || value.commit !== commit) {
    return { problem: "the fingerprint file names another commit" };
  }
  if (value.kind !== kind)
    return { problem: "the fingerprint file is of another kind" };
  const renderer = value.renderer === null ? null : readRenderer(value.renderer);
  if (value.renderer !== null && renderer === null) {
    return { problem: "the fingerprint file's renderer is malformed" };
  }
  if (!Array.isArray(value.shots) || value.shots.length === 0) {
    return { problem: "the fingerprint file lists no shots" };
  }
  const shots: ShotFingerprint[] = [];
  for (const raw of value.shots) {
    if (
      !isObject(raw) ||
      !exactKeys(raw, ["shot", "width", "height", "fingerprint"]) ||
      !text(raw.shot, SHOT) ||
      !side(raw.width) ||
      !side(raw.height) ||
      !text(raw.fingerprint, SHA256)
    ) {
      return { problem: "a fingerprint entry is malformed" };
    }
    shots.push({
      shot: raw.shot,
      width: raw.width,
      height: raw.height,
      fingerprint: raw.fingerprint,
    });
  }
  if (new Set(shots.map((s) => s.shot)).size !== shots.length) {
    return { problem: "the fingerprint file lists a shot twice" };
  }
  return {
    fingerprints: { foremanRenderFingerprints: 1, commit, kind, renderer, shots },
  };
}

const describeRenderer = (renderer: Renderer | null): string =>
  renderer === null
    ? "no renderer recorded"
    : `${renderer.image ?? "no container image"}, browser ${renderer.browser}`;

const sameRenderer = (a: Renderer | null, b: Renderer | null): boolean =>
  a === null || b === null ? a === b : a.image === b.image && a.browser === b.browser;

/**
 * The first difference of a render from the first render, or null when they are identical: the
 * renderer, then each of the first render's shots in its order (missing, another size, other
 * pixels), then a shot the first render does not have.
 */
export function compareFingerprints(
  first: Fingerprints,
  other: Fingerprints,
): string | null {
  if (!sameRenderer(first.renderer, other.renderer)) {
    return `the renderer differs: ${describeRenderer(first.renderer)} in render 1, ${describeRenderer(other.renderer)} here`;
  }
  const byShot = new Map(other.shots.map((s) => [s.shot, s]));
  for (const want of first.shots) {
    const got = byShot.get(want.shot);
    if (!got) return `${want.shot}: missing`;
    if (got.width !== want.width || got.height !== want.height) {
      return `${want.shot}: the size differs, ${want.width}x${want.height} in render 1, ${got.width}x${got.height} here`;
    }
    if (got.fingerprint !== want.fingerprint) return `${want.shot}: the pixels differ`;
  }
  const known = new Set(first.shots.map((s) => s.shot));
  const extra = other.shots.find((s) => !known.has(s.shot));
  if (extra) return `${extra.shot}: not in render 1`;
  return null;
}

/** A source's fingerprints: a bundle folder's, or a fingerprint file's. */
function loadSource(source: string, commit: string, kind: BundleKind): Fingerprints {
  let isFolder: boolean;
  try {
    isFolder = statSync(source).isDirectory();
  } catch {
    throw new CompareError(`${source}: no such bundle folder or fingerprint file`);
  }
  let read: { fingerprints: Fingerprints } | { problem: string };
  if (isFolder) {
    read = bundleFingerprints(source, commit, kind);
  } else {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(source, "utf8"));
    } catch {
      throw new CompareError(`${source}: the fingerprint file is not JSON`);
    }
    read = readFingerprints(raw, commit, kind);
  }
  if ("problem" in read) throw new CompareError(`${source}: ${read.problem}`);
  return read.fingerprints;
}

function main(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      kind: { type: "string" },
      commit: { type: "string" },
      out: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  const kind = KINDS.find((k) => k === values.kind);
  if (!kind) throw new CompareError("--kind must be gallery, options or head-options");
  const commit = values.commit ?? "";
  if (!COMMIT.test(commit)) {
    throw new CompareError("--commit must be a full 40-character commit sha");
  }
  if (positionals.length < 2) {
    throw new CompareError("give at least two renders to compare");
  }
  const renders = positionals.map((source) => loadSource(source, commit, kind));
  const fingerprints = renders[0] as Fingerprints;
  for (const [index, other] of renders.entries()) {
    if (index === 0) continue;
    const difference = compareFingerprints(fingerprints, other);
    if (difference !== null) {
      throw new CompareError(
        `render ${index + 1} (${positionals[index]}) differs from render 1 (${positionals[0]}): ${difference}`,
      );
    }
  }
  if (values.out) {
    mkdirSync(dirname(values.out), { recursive: true });
    writeFileSync(values.out, `${JSON.stringify(fingerprints, null, 2)}\n`);
  }
  console.log(
    `compare-renders: ${positionals.length} renders of the ${kind} bundle for ${commit} are identical: ${fingerprints.shots.length} shots, the same size and pixels; renderer ${describeRenderer(fingerprints.renderer)}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error: unknown) {
    const message = error instanceof CompareError ? error.message : String(error);
    console.error(`compare-renders: ${message}`);
    process.exit(1);
  }
}

// Unit: CI's determinism check (scripts/compare-renders.ts, ADR 0120 slice 1, D-540) on synthetic
// PNGs written as real bundles with the render step's own writer, and its command line in a child
// process. No browser. Identical renders pass; one pixel, another size, a missing shot, an extra
// shot and another renderer each fail with a fixed message that names the first differing shot.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { encodePng } from "../src/adapters/screenshots/png.ts";
import { rasterFingerprint, type Renderer } from "../src/core/screenshot-manifest.ts";
import { solidRaster } from "../src/core/visual-diff.ts";
import {
  bundleFingerprints,
  compareFingerprints,
  readFingerprints,
  type Fingerprints,
} from "../scripts/compare-renders.ts";
import {
  galleryBundle,
  writeBundle,
  type RenderedShot,
} from "../scripts/lib/screenshot-bundle.ts";

const COMMIT = "a".repeat(40);
const SPEC = "design/gallery/example-button/spec.md";
const RENDERER: Renderer = {
  image: `mcr.microsoft.com/playwright:v1.65.1-noble@sha256:${"e".repeat(64)}`,
  browser: "159.0.8154.6",
};

const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "foreman-compare-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Shot {
  variant: string;
  width?: number;
  /** Changes one pixel when set. */
  touched?: boolean;
}

const DEFAULT: Shot[] = [
  { variant: "Primary" },
  { variant: "Secondary" },
  { variant: "Disabled" },
];

/** A gallery bundle of synthetic shots, written as the render step writes it. */
function bundle(shots: Shot[] = DEFAULT, renderer: Renderer | null = RENDERER): string {
  const rendered: RenderedShot[] = shots.map((s, index) => {
    const raster = solidRaster(s.width ?? 20, 10, [240, 240, 240, 255]);
    if (s.touched) raster.data[(4 * 20 + 7) * 4] = 239;
    return {
      component: "example-button",
      variant: s.variant,
      index,
      specPath: SPEC,
      png: encodePng(raster),
    };
  });
  const dir = scratch();
  writeBundle(
    dir,
    galleryBundle(
      COMMIT,
      rendered,
      new Map([[SPEC, new TextEncoder().encode("# Spec\n")]]),
      renderer ?? undefined,
    ),
  );
  return dir;
}

const fingerprintsOf = (dir: string): Fingerprints => {
  const read = bundleFingerprints(dir, COMMIT, "gallery");
  if ("problem" in read) throw new Error(read.problem);
  return read.fingerprints;
};

describe("fingerprints of a bundle", () => {
  it("names each gallery shot, with its size and the fingerprint of its decoded pixels, and the renderer", () => {
    const fingerprints = fingerprintsOf(bundle());
    expect(fingerprints).toEqual({
      foremanRenderFingerprints: 1,
      commit: COMMIT,
      kind: "gallery",
      renderer: RENDERER,
      shots: ["Primary", "Secondary", "Disabled"].map((variant) => ({
        shot: `example-button (${variant})`,
        width: 20,
        height: 10,
        fingerprint: rasterFingerprint(solidRaster(20, 10, [240, 240, 240, 255])),
      })),
    });
    expect(fingerprintsOf(bundle(DEFAULT, null)).renderer).toBeNull();
  });

  it("reads the bundle with the runner's check first", () => {
    const dir = bundle();
    writeFileSync(join(dir, "notes.txt"), "x");
    expect(bundleFingerprints(dir, COMMIT, "gallery")).toEqual({
      problem: "the bundle has a file the manifest does not name: notes.txt",
    });
    expect(bundleFingerprints(bundle(), "b".repeat(40), "gallery")).toEqual({
      problem: "the manifest names another commit",
    });
  });
});

describe("comparing two renders", () => {
  const first = fingerprintsOf(bundle());

  it("passes identical renders", () => {
    expect(compareFingerprints(first, fingerprintsOf(bundle()))).toBeNull();
  });

  it("fails on one pixel, naming the shot", () => {
    const shots = [
      { variant: "Primary" },
      { variant: "Secondary", touched: true },
      { variant: "Disabled" },
    ];
    expect(compareFingerprints(first, fingerprintsOf(bundle(shots)))).toBe(
      "example-button (Secondary): the pixels differ",
    );
  });

  it("fails on another size, naming the shot and both sizes", () => {
    const shots = [{ variant: "Primary", width: 21 }, ...DEFAULT.slice(1)];
    expect(compareFingerprints(first, fingerprintsOf(bundle(shots)))).toBe(
      "example-button (Primary): the size differs, 20x10 in render 1, 21x10 here",
    );
  });

  it("fails on a missing shot", () => {
    expect(
      compareFingerprints(first, fingerprintsOf(bundle(DEFAULT.slice(0, 2)))),
    ).toBe("example-button (Disabled): missing");
  });

  it("fails on an extra shot", () => {
    const shots = [...DEFAULT, { variant: "Hover" }];
    expect(compareFingerprints(first, fingerprintsOf(bundle(shots)))).toBe(
      "example-button (Hover): not in render 1",
    );
  });

  it("names the first differing shot in the first render's order", () => {
    const shots = [
      { variant: "Primary" },
      { variant: "Secondary", touched: true },
      { variant: "Disabled", width: 30 },
    ];
    expect(compareFingerprints(first, fingerprintsOf(bundle(shots)))).toBe(
      "example-button (Secondary): the pixels differ",
    );
  });

  it("fails on another renderer before any shot", () => {
    const local = { image: null, browser: "159.0.8154.6" };
    expect(compareFingerprints(first, fingerprintsOf(bundle(DEFAULT, local)))).toBe(
      `the renderer differs: ${RENDERER.image}, browser 159.0.8154.6 in render 1, no container image, browser 159.0.8154.6 here`,
    );
    expect(compareFingerprints(first, fingerprintsOf(bundle(DEFAULT, null)))).toBe(
      `the renderer differs: ${RENDERER.image}, browser 159.0.8154.6 in render 1, no renderer recorded here`,
    );
  });
});

describe("reading a fingerprint file", () => {
  const file = fingerprintsOf(bundle());

  it("reads back what --out writes", () => {
    expect(
      readFingerprints(JSON.parse(JSON.stringify(file)), COMMIT, "gallery"),
    ).toEqual({
      fingerprints: file,
    });
  });

  it("refuses another commit or kind, a malformed entry or renderer, an unknown field and a doubled shot", () => {
    const read = (value: unknown, kind: "gallery" | "options" = "gallery") =>
      readFingerprints(value, COMMIT, kind);
    expect(read({ ...file, commit: "b".repeat(40) })).toEqual({
      problem: "the fingerprint file names another commit",
    });
    expect(read(file, "options")).toEqual({
      problem: "the fingerprint file is of another kind",
    });
    expect(read({ ...file, extra: 1 })).toEqual({
      problem: "the fingerprint file is not version 1",
    });
    expect(read({ ...file, renderer: { image: "latest", browser: "1" } })).toEqual({
      problem: "the fingerprint file's renderer is malformed",
    });
    expect(read({ ...file, shots: [] })).toEqual({
      problem: "the fingerprint file lists no shots",
    });
    const [shot] = file.shots;
    expect(read({ ...file, shots: [{ ...shot, fingerprint: "x" }] })).toEqual({
      problem: "a fingerprint entry is malformed",
    });
    expect(read({ ...file, shots: [shot, shot] })).toEqual({
      problem: "the fingerprint file lists a shot twice",
    });
  });
});

describe("the command line", () => {
  const compare = (args: string[]) =>
    spawnSync(
      process.execPath,
      [join(process.cwd(), "scripts/compare-renders.ts"), ...args],
      {
        encoding: "utf8",
        timeout: 60_000,
      },
    );
  const base = ["--kind", "gallery", "--commit", COMMIT];

  it("passes three identical renders, writes the first's fingerprints, and passes them against a fourth", () => {
    const out = join(scratch(), "fingerprints", "gallery.json");
    const result = compare([...base, "--out", out, bundle(), bundle(), bundle()]);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      `compare-renders: 3 renders of the gallery bundle for ${COMMIT} are identical: 3 shots, the same size and pixels; renderer ${RENDERER.image}, browser 159.0.8154.6\n`,
    );
    expect(JSON.parse(readFileSync(out, "utf8"))).toEqual(fingerprintsOf(bundle()));

    const fresh = compare([...base, out, bundle()]);
    expect(fresh.stderr).toBe("");
    expect(fresh.status).toBe(0);
  });

  it("fails naming the render and the first differing shot, and writes nothing", () => {
    const first = bundle();
    const touched = bundle([
      { variant: "Primary", touched: true },
      ...DEFAULT.slice(1),
    ]);
    const out = join(scratch(), "gallery.json");
    const result = compare([...base, "--out", out, first, bundle(), touched]);
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      `compare-renders: render 3 (${touched}) differs from render 1 (${first}): example-button (Primary): the pixels differ\n`,
    );
    expect(() => readFileSync(out)).toThrow();
  });

  it("refuses a bad source, a fingerprint file of another commit and fewer than two renders", () => {
    const missing = join(scratch(), "nothing");
    expect(compare([...base, bundle(), missing]).stderr).toBe(
      `compare-renders: ${missing}: no such bundle folder or fingerprint file\n`,
    );
    const other = join(scratch(), "other.json");
    writeFileSync(
      other,
      JSON.stringify({ ...fingerprintsOf(bundle()), commit: "b".repeat(40) }),
    );
    const refused = compare([...base, other, bundle()]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toBe(
      `compare-renders: ${other}: the fingerprint file names another commit\n`,
    );
    expect(compare([...base, bundle()]).stderr).toBe(
      "compare-renders: give at least two renders to compare\n",
    );
    expect(
      compare(["--kind", "screens", "--commit", COMMIT, bundle(), bundle()]).stderr,
    ).toBe("compare-renders: --kind must be gallery, options or head-options\n");
  });
});

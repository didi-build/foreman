// Unit: CI's determinism check (scripts/compare-renders.ts, ADR 0120 slices 1 and 2, D-540) on
// synthetic PNGs written as real bundles with the render step's own writer, and its command line in
// a child process. No browser. Identical renders pass; one pixel, another size, a missing shot, an
// extra shot and another renderer each fail with a fixed message that names the first differing
// shot. The screens bundle (version 2) is compared the same way, each render named by its screen.
// Since D-552 the gallery bundle is version 2 with no spec copies, and these are the only kinds.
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
  screensBundle,
  writeBundle,
  type RenderedShot,
} from "../scripts/lib/screenshot-bundle.ts";

const COMMIT = "a".repeat(40);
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
      png: encodePng(raster),
    };
  });
  const dir = scratch();
  writeBundle(dir, galleryBundle(COMMIT, rendered, renderer ?? undefined));
  return dir;
}

const OPTION = { name: "calm", path: "design/gallery/example/options/calm" };

/** A screens bundle of one screen under screens/ and the same screen in an option folder. */
function screensBundleDir(touched = false): string {
  const tall = solidRaster(20, 30, [250, 250, 250, 255]);
  if (touched) tall.data[(4 * 20 + 7) * 4] = 249;
  const dir = scratch();
  writeBundle(
    dir,
    screensBundle(
      COMMIT,
      [
        {
          screen: "example/welcome",
          source: `${OPTION.path}/screens/welcome.screen.tsx`,
          option: OPTION,
          render: "phone",
          png: encodePng(tall),
        },
        {
          screen: "example/welcome",
          source: "screens/example/welcome.screen.tsx",
          option: null,
          render: "phone",
          png: encodePng(solidRaster(20, 10, [240, 240, 240, 255])),
        },
      ],
      RENDERER,
    ),
  );
  return dir;
}

const fingerprintsOf = (
  dir: string,
  kind: "gallery" | "screens" = "gallery",
): Fingerprints => {
  const read = bundleFingerprints(dir, COMMIT, kind);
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

  it("names each screen render by its screen and render, and by its option folder when it has one (ADR 0120 slice 2)", () => {
    const fingerprints = fingerprintsOf(screensBundleDir(), "screens");
    expect(fingerprints.kind).toBe("screens");
    expect(
      fingerprints.shots.map(({ shot, width, height }) => [shot, width, height]),
    ).toEqual([
      [`example/welcome (phone) in ${OPTION.path}`, 20, 30],
      ["example/welcome (phone)", 20, 10],
    ]);
    expect(
      compareFingerprints(fingerprints, fingerprintsOf(screensBundleDir(), "screens")),
    ).toBeNull();
    expect(
      compareFingerprints(
        fingerprints,
        fingerprintsOf(screensBundleDir(true), "screens"),
      ),
    ).toBe(`example/welcome (phone) in ${OPTION.path}: the pixels differ`);
    expect(
      readFingerprints(JSON.parse(JSON.stringify(fingerprints)), COMMIT, "screens"),
    ).toEqual({ fingerprints });
    // A gallery bundle is not a screens bundle.
    expect(bundleFingerprints(bundle(), COMMIT, "screens")).toEqual({
      problem: "the manifest is not version 2 of the screenshot manifest",
    });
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
    const read = (value: unknown, kind: "gallery" | "screens" = "gallery") =>
      readFingerprints(value, COMMIT, kind);
    expect(read({ ...file, commit: "b".repeat(40) })).toEqual({
      problem: "the fingerprint file names another commit",
    });
    expect(read(file, "screens")).toEqual({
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
    // The option page kinds went with the option pages (D-552).
    for (const kind of ["pages", "options", "head-options"]) {
      expect(
        compare(["--kind", kind, "--commit", COMMIT, bundle(), bundle()]).stderr,
        kind,
      ).toBe("compare-renders: --kind must be gallery or screens\n");
    }
  });

  it("compares screens bundles and their fingerprint file (ADR 0120 slice 2)", () => {
    const screens = ["--kind", "screens", "--commit", COMMIT];
    const out = join(scratch(), "screens.json");
    const result = compare([
      ...screens,
      "--out",
      out,
      screensBundleDir(),
      screensBundleDir(),
    ]);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      `compare-renders: 2 renders of the screens bundle for ${COMMIT} are identical: 2 shots, the same size and pixels; renderer ${RENDERER.image}, browser 159.0.8154.6\n`,
    );
    const touched = screensBundleDir(true);
    const fresh = compare([...screens, out, touched]);
    expect(fresh.status).toBe(1);
    expect(fresh.stderr).toBe(
      `compare-renders: render 2 (${touched}) differs from render 1 (${out}): example/welcome (phone) in ${OPTION.path}: the pixels differ\n`,
    );
  });
});

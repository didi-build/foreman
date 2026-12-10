// Unit: the screens manifest, version 2 (ADR 0120 slice 2), and the gallery manifest, version 2
// with no spec copies (ADR 0120 slice 6c, D-552), as `readScreenshotManifest` reads them, and the
// `options` and `head-options` kinds staying at version 1, which no kit renders now but the visual
// call still reads (N-130). Plain values, no files. The gallery's other rules are tested in
// test/visual-comparison.test.ts.
import { describe, expect, it } from "vitest";

import { MANIFEST_VERSIONS, readScreenshotManifest } from "./screenshot-manifest.ts";

const COMMIT = "c".repeat(40);
const OPTION = "design/gallery/chat/options/calm";

const entry = (extra: Record<string, unknown> = {}) => ({
  screen: "chat/thread",
  render: "phone",
  option: null,
  file: "screens/chat/thread/phone.png",
  sha256: "0".repeat(64),
  width: 375,
  height: 812,
  ...extra,
});

const screens = (list: unknown[] = [entry()], extra: Record<string, unknown> = {}) => ({
  foremanScreenshots: 2,
  kind: "screens",
  commit: COMMIT,
  screens: list,
  ...extra,
});

const read = (value: unknown) => readScreenshotManifest(value, COMMIT, "screens");

describe("the screens manifest, version 2 (unit: ADR 0120 slice 2)", () => {
  it("reads each screen render with its id, render, option, file, hash and size", () => {
    const inOption = entry({
      option: { name: "calm", path: OPTION },
      file: `${OPTION}/screens/thread/phone.png`,
      height: 1500,
    });
    expect(read(screens([entry(), inOption]))).toEqual({
      manifest: { kind: "screens", commit: COMMIT, screens: [entry(), inOption] },
    });
  });

  it("reads the optional renderer as the other kinds do", () => {
    const renderer = {
      image: `mcr.microsoft.com/playwright:v1.65.1-noble@sha256:${"d".repeat(64)}`,
      browser: "159.0.8154.6",
    };
    expect(read(screens(undefined, { renderer }))).toMatchObject({
      manifest: { renderer },
    });
    expect(read(screens(undefined, { renderer: { image: "latest" } }))).toEqual({
      problem: "the manifest's renderer is malformed",
    });
  });

  it("keeps the options kinds at version 1 and the gallery and screens kinds at version 2", () => {
    expect(MANIFEST_VERSIONS).toEqual({
      gallery: 2,
      options: 1,
      "head-options": 1,
      screens: 2,
    });
    expect(read(screens(undefined, { foremanScreenshots: 1 }))).toEqual({
      problem: "the manifest is not version 2 of the screenshot manifest",
    });
    // A version 2 manifest is never one of the options kinds, whatever it holds.
    for (const kind of ["options", "head-options"] as const) {
      expect(
        readScreenshotManifest(
          { foremanScreenshots: 2, kind, commit: COMMIT, options: [] },
          COMMIT,
          kind,
        ),
      ).toEqual({
        problem: "the manifest is not version 1 of the screenshot manifest",
      });
    }
    expect(readScreenshotManifest(screens(), COMMIT, "gallery")).toEqual({
      problem: "the manifest is not version 2 of the screenshot manifest",
    });
  });

  it("refuses another commit or kind, an unknown field, and no screens", () => {
    expect(readScreenshotManifest(screens(), "d".repeat(40), "screens")).toEqual({
      problem: "the manifest names another commit",
    });
    expect(read(screens(undefined, { kind: "gallery" }))).toEqual({
      problem: "the manifest is of the other kind",
    });
    expect(read(screens(undefined, { extra: 1 }))).toEqual({
      problem: "the manifest is not version 2 of the screenshot manifest",
    });
    expect(read(screens([]))).toEqual({ problem: "the manifest lists no screenshots" });
  });

  it("refuses an entry with the wrong fields, a bad name, file, hash or size", () => {
    const fields = { problem: "a screen entry has the wrong fields" };
    const names = {
      problem: "a screen entry has a bad screen id, render name, file or hash",
    };
    const size = { problem: "a screen entry has a bad size" };
    const noOption: Record<string, unknown> = entry();
    delete noOption.option;
    for (const [bad, problem] of [
      [noOption, fields],
      [entry({ extra: 1 }), fields],
      [entry({ screen: "thread" }), names],
      [entry({ screen: "Chat/thread" }), names],
      [entry({ screen: "chat/thread/more" }), names],
      [entry({ render: "Phone" }), names],
      [entry({ file: "../thread.png" }), names],
      [entry({ sha256: "x" }), names],
      [entry({ width: 0 }), size],
      [entry({ height: 8001 }), size],
      [entry({ height: 1.5 }), size],
    ] as const) {
      expect(read(screens([bad]))).toEqual(problem);
    }
  });

  it("refuses an option that is malformed or not an options folder of the screen's feature", () => {
    const problem = {
      problem:
        "a screen entry's option is malformed or not an options folder of its feature",
    };
    for (const option of [
      "calm",
      { name: "calm" },
      { name: "calm", path: OPTION, extra: 1 },
      { name: "bold", path: OPTION },
      { name: "calm", path: "design/gallery/other/options/calm" },
      { name: "calm", path: "design/gallery/chat/more/options/calm" },
      { name: "calm", path: "design/chat/options/calm" },
      { name: "Calm", path: "design/gallery/chat/options/Calm" },
      { name: "calm", path: "src/gallery/chat/options/calm" },
    ]) {
      expect(read(screens([entry({ option })]))).toEqual(problem);
    }
  });

  it("refuses a screen's render listed twice in one place, and takes one per option and under screens/", () => {
    const calm = { name: "calm", path: OPTION };
    const bold = { name: "bold", path: "design/gallery/chat/options/bold" };
    const twice = { problem: "the manifest lists a screen's render twice" };
    expect(read(screens([entry(), entry({ file: "other.png" })]))).toEqual(twice);
    expect(
      read(screens([entry({ option: calm }), entry({ option: calm, file: "b.png" })])),
    ).toEqual(twice);
    expect(
      read(
        screens([
          entry(),
          entry({ option: calm, file: "a.png" }),
          entry({ option: bold, file: "b.png" }),
          entry({ render: "dark", file: "c.png" }),
        ]),
      ),
    ).toHaveProperty("manifest");
  });
});

describe("the gallery manifest, version 2 (unit: ADR 0120 slice 6c, D-552)", () => {
  const shot = (extra: Record<string, unknown> = {}) => ({
    component: "example-button",
    variant: "Primary",
    file: "gallery/example-button/Primary.png",
    sha256: "0".repeat(64),
    width: 120,
    height: 48,
    ...extra,
  });
  const gallery = (
    list: unknown[] = [shot()],
    extra: Record<string, unknown> = {},
  ) => ({
    foremanScreenshots: 2,
    kind: "gallery",
    commit: COMMIT,
    shots: list,
    ...extra,
  });
  const readGallery = (value: unknown) =>
    readScreenshotManifest(value, COMMIT, "gallery");

  it("reads each shot with its component, variant, file, hash and size, and no spec", () => {
    const other = shot({
      component: "chat-bubble",
      file: "gallery/chat-bubble/Primary.png",
    });
    expect(readGallery(gallery([shot(), other]))).toEqual({
      manifest: { kind: "gallery", commit: COMMIT, shots: [shot(), other] },
    });
  });

  it("refuses version 1, a spec list and a shot that names its spec", () => {
    expect(readGallery(gallery(undefined, { foremanScreenshots: 1 }))).toEqual({
      problem: "the manifest is not version 2 of the screenshot manifest",
    });
    // The version 1 shape the kits wrote before D-552.
    expect(
      readGallery({
        foremanScreenshots: 1,
        kind: "gallery",
        commit: COMMIT,
        shots: [shot({ specPath: "design/gallery/example-button/spec.md" })],
        specs: [],
      }),
    ).toEqual({ problem: "the manifest is not version 2 of the screenshot manifest" });
    expect(readGallery(gallery(undefined, { specs: [] }))).toEqual({
      problem: "the manifest is not version 2 of the screenshot manifest",
    });
    expect(
      readGallery(
        gallery([shot({ specPath: "design/gallery/example-button/spec.md" })]),
      ),
    ).toEqual({ problem: "a gallery entry has the wrong fields" });
    expect(readGallery(gallery([shot({ specPath: null })]))).toEqual({
      problem: "a gallery entry has the wrong fields",
    });
  });
});

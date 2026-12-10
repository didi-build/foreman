// Unit: the plain parts of CI's render step (scripts/lib/screenshot-bundle.ts): which screen
// entries it renders (ADR 0120 slice 2) and the bundles it writes, the gallery (version 2 with no
// spec copies since D-552) and the screens, read back with the runner's own manifest check. Also
// the screenshots workflow as written: two bundles, no option pages, and a screen that fails to
// render or upload fails the job. No browser.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import { artifactName } from "../src/adapters/screenshots/github-artifacts.ts";
import { encodePng } from "../src/adapters/screenshots/png.ts";
import { readScreenshotManifest } from "../src/core/visual-comparison.ts";
import {
  checkBundle,
  galleryBundle,
  galleryShotFile,
  screenShotFile,
  screensBundle,
  screensToRender,
  sha256,
  writeBundle,
} from "../scripts/lib/screenshot-bundle.ts";

const COMMIT = "a".repeat(40);
const OTHER = "b".repeat(40);

const png = (width: number, height: number, grey = 200): Uint8Array =>
  encodePng({ width, height, data: new Uint8Array(width * height * 4).fill(grey) });

const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "foreman-bundle-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("screen entries to render (ADR 0120 section 4)", () => {
  const OPTION = "design/gallery/chat/options/calm";
  const listed = [
    { id: "chat/thread", source: "screens/chat/thread.screen.tsx" },
    { id: "chat/thread", source: `${OPTION}/screens/thread.screen.tsx` },
    { id: "chat/list", source: `${OPTION}/screens/list.screen.tsx` },
  ];
  const tracked = [
    ...listed.map((s) => s.source),
    "screens/chat/thread.css",
    `${OPTION}/components/note/Note.tsx`,
    "test/fixtures/sample.screen.tsx",
    "components/example-button/ExampleButton.tsx",
  ];

  it("takes every screen the gallery lists, in file order, with the option folder it sits in", () => {
    expect(screensToRender(listed, tracked)).toEqual({
      screens: [
        {
          screen: "chat/list",
          source: `${OPTION}/screens/list.screen.tsx`,
          option: { name: "calm", path: OPTION },
        },
        {
          screen: "chat/thread",
          source: `${OPTION}/screens/thread.screen.tsx`,
          option: { name: "calm", path: OPTION },
        },
        {
          screen: "chat/thread",
          source: "screens/chat/thread.screen.tsx",
          option: null,
        },
      ],
    });
    expect(screensToRender([], ["README.md"])).toEqual({ screens: [] });
  });

  it("refuses a screen file under screens/ or design/ that the gallery's patterns do not find", () => {
    for (const misplaced of [
      "screens/thread.screen.tsx",
      "screens/chat/more/thread.screen.tsx",
      "design/gallery/chat/screens/thread.screen.tsx",
      `${OPTION}/thread.screen.tsx`,
      `${OPTION}/screens/more/thread.screen.tsx`,
    ]) {
      expect(screensToRender(listed, [...tracked, misplaced])).toEqual({
        problem: `${misplaced}: a screen file must be screens/<feature>/<screen>.screen.tsx or in an option folder's screens/, where the gallery finds it`,
      });
    }
  });

  it("refuses a listed screen that is not a file of the commit", () => {
    expect(screensToRender(listed, tracked.slice(1))).toEqual({
      problem:
        "screens/chat/thread.screen.tsx: the gallery lists a screen that is not a file of the commit",
    });
  });

  it("refuses an id that is not <feature>/<screen> from the path, and a part that is not a name", () => {
    const one = (id: string, source: string) =>
      screensToRender([{ id, source }], [source]);
    expect(one("chat/threads", "screens/chat/thread.screen.tsx")).toEqual({
      problem:
        "screens/chat/thread.screen.tsx: the file must export `screen`, a screen entry whose id is <feature>/<screen> from its path",
    });
    // The feature is the option folder's, not the area's.
    expect(one("gallery/thread", `${OPTION}/screens/thread.screen.tsx`)).toHaveProperty(
      "problem",
      expect.stringContaining("must export `screen`"),
    );
    for (const source of [
      "screens/Chat/thread.screen.tsx",
      "screens/chat/Thread.screen.tsx",
      "design/gallery/chat/options/Calm/screens/thread.screen.tsx",
    ]) {
      expect(one("chat/thread", source)).toEqual({
        problem: `${source}: a screen's feature, file name and option must be lowercase letters, digits and hyphens`,
      });
    }
  });
});

describe("writing a bundle and reading it back with the runner's check", () => {
  const shots = [
    { component: "example-button", variant: "Primary", index: 0, png: png(173, 74) },
    {
      component: "example-button",
      variant: "Big Wide",
      index: 1,
      png: png(200, 80, 90),
    },
    // An entry with no spec is shot the same way (D-552).
    { component: "status-chip", variant: "Default", index: 0, png: png(60, 24, 120) },
  ];

  it("writes the gallery manifest in version 2 with every file and hash, and no spec (D-552)", () => {
    const dir = scratch();
    writeBundle(dir, galleryBundle(COMMIT, shots));
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    expect(manifest).toEqual({
      foremanScreenshots: 2,
      kind: "gallery",
      commit: COMMIT,
      shots: [
        {
          component: "example-button",
          variant: "Primary",
          file: "shots/example-button/01-primary.png",
          sha256: sha256(shots[0]!.png),
          width: 173,
          height: 74,
        },
        {
          component: "example-button",
          variant: "Big Wide",
          file: "shots/example-button/02-big-wide.png",
          sha256: sha256(shots[1]!.png),
          width: 200,
          height: 80,
        },
        {
          component: "status-chip",
          variant: "Default",
          file: "shots/status-chip/01-default.png",
          sha256: sha256(shots[2]!.png),
          width: 60,
          height: 24,
        },
      ],
    });
    expect("manifest" in readScreenshotManifest(manifest, COMMIT, "gallery")).toBe(
      true,
    );
    // The bundle holds the manifest and the shots: no spec copies.
    expect(checkBundle(dir, COMMIT, "gallery")).toEqual({
      summary: { kind: "gallery", images: 3, extras: 2 },
    });
  });

  it("names a variant's file by its place, so two names that look alike do not collide", () => {
    expect(galleryShotFile("x", 0, "A b")).not.toBe(galleryShotFile("x", 1, "a-b"));
    expect(galleryShotFile("x", 2, "!!")).toBe("shots/x/03-variant.png");
  });

  it("records the renderer when given, after the commit, and the runner's check reads it (ADR 0120 6.2, D-540)", () => {
    const renderer = {
      image: `mcr.microsoft.com/playwright:v1.65.1-noble@sha256:${"c".repeat(64)}`,
      browser: "159.0.8154.6",
    };
    const gallery = scratch();
    writeBundle(gallery, galleryBundle(COMMIT, shots, renderer));
    const manifest = JSON.parse(readFileSync(join(gallery, "manifest.json"), "utf8"));
    expect(Object.keys(manifest)).toEqual([
      "foremanScreenshots",
      "kind",
      "commit",
      "renderer",
      "shots",
    ]);
    expect(manifest.renderer).toEqual(renderer);
    expect(readScreenshotManifest(manifest, COMMIT, "gallery")).toMatchObject({
      manifest: { renderer },
    });
    expect(checkBundle(gallery, COMMIT, "gallery")).toEqual({
      summary: { kind: "gallery", images: 3, extras: 2 },
    });

    // A local render names no image.
    const local = { image: null, browser: "159.0.8154.6" };
    const unpinned = scratch();
    writeBundle(unpinned, galleryBundle(COMMIT, shots, local));
    expect(
      JSON.parse(readFileSync(join(unpinned, "manifest.json"), "utf8")).renderer,
    ).toEqual(local);
    expect(checkBundle(unpinned, COMMIT, "gallery")).toHaveProperty("summary");

    // Without one, the manifest has none.
    const none = scratch();
    writeBundle(none, galleryBundle(COMMIT, shots));
    expect(
      JSON.parse(readFileSync(join(none, "manifest.json"), "utf8")),
    ).not.toHaveProperty("renderer");
  });

  it("writes the screens manifest in version 2, one entry per screen and render, files named by the entry (ADR 0120)", () => {
    const option = { name: "calm", path: "design/gallery/chat/options/calm" };
    const rendered = [
      {
        screen: "chat/thread",
        source: `${option.path}/screens/thread.screen.tsx`,
        option,
        render: "phone",
        png: png(375, 1500),
      },
      {
        screen: "chat/thread",
        source: "screens/chat/thread.screen.tsx",
        option: null,
        render: "phone",
        png: png(375, 812, 90),
      },
    ];
    const renderer = { image: null, browser: "159.0.8154.6" };
    const dir = scratch();
    writeBundle(dir, screensBundle(COMMIT, rendered, renderer));
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    expect(manifest).toEqual({
      foremanScreenshots: 2,
      kind: "screens",
      commit: COMMIT,
      renderer,
      screens: [
        {
          screen: "chat/thread",
          render: "phone",
          option,
          file: "design/gallery/chat/options/calm/screens/thread/phone.png",
          sha256: sha256(rendered[0]!.png),
          width: 375,
          height: 1500,
        },
        {
          screen: "chat/thread",
          render: "phone",
          option: null,
          file: "screens/chat/thread/phone.png",
          sha256: sha256(rendered[1]!.png),
          width: 375,
          height: 812,
        },
      ],
    });
    expect(Object.keys(manifest)).toEqual([
      "foremanScreenshots",
      "kind",
      "commit",
      "renderer",
      "screens",
    ]);
    expect(readScreenshotManifest(manifest, COMMIT, "screens")).toHaveProperty(
      "manifest",
    );
    expect(checkBundle(dir, COMMIT, "screens")).toEqual({
      summary: { kind: "screens", images: 2, extras: 1 },
    });
    // Neither reader takes one kind's manifest for the other's.
    expect(checkBundle(dir, COMMIT, "gallery")).toEqual({
      problem: "the manifest is not version 2 of the screenshot manifest",
    });
    const gallery = scratch();
    writeBundle(gallery, galleryBundle(COMMIT, shots));
    expect(checkBundle(gallery, COMMIT, "screens")).toEqual({
      problem: "the manifest is not version 2 of the screenshot manifest",
    });
    // Without a renderer, the manifest has none.
    const none = scratch();
    writeBundle(none, screensBundle(COMMIT, rendered.slice(1)));
    expect(
      JSON.parse(readFileSync(join(none, "manifest.json"), "utf8")),
    ).not.toHaveProperty("renderer");
    expect(checkBundle(none, COMMIT, "screens")).toEqual({
      summary: { kind: "screens", images: 1, extras: 0 },
    });
  });

  it("names a screen render's file by its entry's file and the render", () => {
    expect(screenShotFile("screens/chat/thread.screen.tsx", "phone")).toBe(
      "screens/chat/thread/phone.png",
    );
    expect(
      screenShotFile("design/a/chat/options/calm/screens/thread.screen.tsx", "dark"),
    ).toBe("design/a/chat/options/calm/screens/thread/dark.png");
  });

  it("refuses to write into a folder that is not empty", () => {
    const dir = scratch();
    writeFileSync(join(dir, "stale.png"), "x");
    expect(() => writeBundle(dir, galleryBundle(COMMIT, shots))).toThrow(/not empty/);
  });

  it("fails the check on another commit or kind, a changed or missing file, a wrong size and an extra file", () => {
    const write = () => {
      const dir = scratch();
      writeBundle(dir, galleryBundle(COMMIT, shots));
      return dir;
    };
    expect(checkBundle(write(), OTHER, "gallery")).toEqual({
      problem: "the manifest names another commit",
    });
    expect(checkBundle(write(), COMMIT, "screens")).toEqual({
      problem: "the manifest is not version 2 of the screenshot manifest",
    });

    let dir = write();
    writeFileSync(join(dir, "shots/example-button/01-primary.png"), png(173, 74, 10));
    expect(checkBundle(dir, COMMIT, "gallery")).toEqual({
      problem: "shots/example-button/01-primary.png does not match its SHA-256",
    });

    dir = write();
    rmSync(join(dir, "shots/status-chip/01-default.png"));
    expect(checkBundle(dir, COMMIT, "gallery")).toEqual({
      problem: "the bundle has no file shots/status-chip/01-default.png",
    });

    dir = write();
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    manifest.shots[0].width = 174;
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
    expect(checkBundle(dir, COMMIT, "gallery")).toEqual({
      problem: "shots/example-button/01-primary.png is not the size the manifest gives",
    });

    dir = write();
    writeFileSync(join(dir, "notes.txt"), "x");
    expect(checkBundle(dir, COMMIT, "gallery")).toEqual({
      problem: "the bundle has a file the manifest does not name: notes.txt",
    });

    dir = scratch();
    expect(checkBundle(dir, COMMIT, "gallery")).toEqual({
      problem: "manifest.json is missing or not JSON",
    });
  });
});

describe("the screenshots workflow (.github/workflows/screenshots.yml)", () => {
  const text = readFileSync(".github/workflows/screenshots.yml", "utf8");
  const workflow = parseYaml(text) as {
    on: Record<string, unknown>;
    permissions: Record<string, unknown>;
    jobs: Record<
      string,
      {
        needs?: string;
        permissions: Record<string, string>;
        container?: { image?: string };
        env?: Record<string, string>;
        steps: {
          id?: string;
          if?: string;
          "continue-on-error"?: boolean;
          uses?: string;
          run?: string;
          with?: Record<string, unknown>;
        }[];
      }
    >;
  };
  const job = workflow.jobs["render-screenshots"]!;
  const jobs = Object.entries(workflow.jobs);
  const runsOf = (steps: { run?: string }[]) =>
    steps.flatMap((s) => (s.run ? [s.run] : []));
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };

  it("runs on pull requests with no permission beyond contents: read and no secrets", () => {
    expect(Object.keys(workflow.on)).toEqual(["pull_request"]);
    expect(workflow.permissions).toEqual({});
    for (const [id, each] of jobs)
      expect(each.permissions, id).toEqual({ contents: "read" });
    expect(text).not.toMatch(/secrets\./);
  });

  it("renders at the PR head, not the merge commit, and keeps no credentials", () => {
    for (const [id, each] of jobs) {
      const checkout = each.steps.find((s) => s.uses?.startsWith("actions/checkout@"));
      expect(checkout?.with?.ref, id).toBe("${{ github.event.pull_request.head.sha }}");
      expect(checkout?.with?.["persist-credentials"], id).toBe(false);
    }
  });

  it("pins every action by full commit SHA", () => {
    for (const [, each] of jobs) {
      for (const step of each.steps.filter((s) => s.uses)) {
        expect(step.uses).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
      }
    }
  });

  it("uploads each bundle under the artifact name the runner reads, from the render job only", () => {
    const uploads = job.steps.filter((s) =>
      s.uses?.startsWith("actions/upload-artifact@"),
    );
    expect(uploads.map((s) => s.with?.name)).toEqual([
      artifactName("gallery"),
      artifactName("screens"),
    ]);
    expect(artifactName("screens")).toBe("foreman-screenshots-screens");
    expect(uploads.map((s) => s.with?.path)).toEqual([
      "screenshots/gallery/",
      "screenshots/screens/",
    ]);
    // The determinism jobs upload only their fingerprints, under a name the runner never reads.
    const others = jobs
      .filter(([id]) => id !== "render-screenshots")
      .flatMap(([, each]) => each.steps)
      .filter((s) => s.uses?.startsWith("actions/upload-artifact@"));
    expect(others.map((s) => s.with?.name)).toEqual([
      "render-determinism-fingerprints",
    ]);
  });

  it("renders no option pages: no options or head-options step, artifact or changed-paths render (D-552)", () => {
    for (const [id, each] of jobs) {
      for (const run of runsOf(each.steps)) {
        expect(run, id).not.toMatch(/--kind (head-)?options\b/);
        expect(run, id).not.toContain("--changed-since");
      }
    }
    expect(text).not.toContain(artifactName("options"));
    expect(text).not.toContain(artifactName("head-options"));
    expect(text).not.toMatch(/screenshots\/(head-)?options/);
    expect(text).not.toContain("BASE_SHA");
    // Every kind the render job runs is one the kit renders.
    expect(
      runsOf(job.steps).flatMap((r) =>
        [...r.matchAll(/--kind (\S+)/g)].map((m) => m[1]),
      ),
    ).toEqual(["gallery", "screens"]);
  });

  it("renders the screens after the gallery's upload, and a screen that fails to render or upload fails the job (ADR 0120, D-552)", () => {
    const steps = job.steps;
    const screens = steps.findIndex((s) => s.run?.includes("--kind screens"));
    const upload = steps.findIndex((s) => s.with?.name === artifactName("screens"));
    const galleryUpload = steps.findIndex(
      (s) => s.with?.name === artifactName("gallery"),
    );
    expect(screens).toBe(galleryUpload + 1);
    expect(upload).toBe(screens + 1);
    // The screens upload is the job's last step.
    expect(upload).toBe(steps.length - 1);
    expect(steps[screens]).toEqual({
      name: "Render every screen entry at the head",
      run: 'node scripts/render-screenshots.ts --kind screens --commit "$HEAD_SHA" --out screenshots/screens',
    });
    // No manifest (no screen entries at the head) uploads nothing; any other failure fails here.
    expect(steps[upload]?.if).toBe(
      "hashFiles('screenshots/screens/manifest.json') != ''",
    );
    expect(steps[upload]?.with?.["if-no-files-found"]).toBe("error");
    // No step in any job continues on error or reads another step's outcome.
    for (const [id, each] of jobs) {
      for (const step of each.steps) {
        expect(step, id).not.toHaveProperty("continue-on-error");
        expect(step.if ?? "", id).not.toContain("steps.");
      }
    }
  });

  it("drives the browser through playwright-core at an exact version", () => {
    // A runtime dependency since QA's browser host needs it too (ADR 0119 slice 5b), still exact.
    expect(pkg.dependencies["playwright-core"]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.devDependencies["playwright-core"]).toBeUndefined();
    const runs = runsOf(job.steps).join("\n");
    expect(runs).toContain("--kind gallery");
    expect(runs).toContain("--kind screens");
  });

  it("renders in Playwright's image for that version, pinned by digest, and records it in each manifest (ADR 0120 6.2, D-540)", () => {
    const image = `mcr.microsoft.com/playwright:v${pkg.dependencies["playwright-core"]}-noble`;
    for (const [id, each] of jobs) {
      expect(each.container?.image, id).toMatch(/@sha256:[0-9a-f]{64}$/);
      expect(each.container?.image?.split("@")[0], id).toBe(image);
      // Every job uses the same image, and passes the same reference to the render step.
      expect(each.container?.image, id).toBe(job.container?.image);
      expect(each.env?.RENDERER_IMAGE, id).toBe(each.container?.image);
      // The image's own Chromium: no browser is chosen on the command line.
      for (const run of runsOf(each.steps)) expect(run, id).not.toContain("--browser");
      // The container runs as root and the checkout is the runner user's, so git must trust it.
      const runs = runsOf(each.steps);
      const trust = runs.indexOf(
        'git config --global --add safe.directory "$GITHUB_WORKSPACE"',
      );
      expect(trust, id).toBeGreaterThanOrEqual(0);
      expect(trust, id).toBeLessThan(runs.indexOf("npm ci"));
    }
  });

  it("renders the gallery and the screens three times in one job and once on a fresh machine, and compares the pixels (ADR 0120 slices 1 and 2)", () => {
    const first = workflow.jobs["render-determinism"]!;
    const fresh = workflow.jobs["render-determinism-fresh"]!;
    expect(jobs.map(([id]) => id)).toEqual([
      "render-screenshots",
      "render-determinism",
      "render-determinism-fresh",
    ]);
    expect(first.needs).toBeUndefined();
    expect(fresh.needs).toBe("render-determinism");

    const firstRuns = runsOf(first.steps);
    const loops = firstRuns.filter((r) => r.includes("for run in 1 2 3"));
    expect(loops).toHaveLength(2);
    expect(loops[0]).toContain(
      'node scripts/render-screenshots.ts --kind gallery --commit "$HEAD_SHA" --out "determinism/run-$run"',
    );
    expect(loops[1]).toContain(
      'node scripts/render-screenshots.ts --kind screens --commit "$HEAD_SHA" --out "determinism/screens-$run"',
    );
    const compares = firstRuns.filter((r) => r.includes("compare-renders.ts"));
    expect(compares).toEqual([
      'node scripts/compare-renders.ts --kind gallery --commit "$HEAD_SHA" --out determinism/fingerprints.json determinism/run-1 determinism/run-2 determinism/run-3',
      'node scripts/compare-renders.ts --kind screens --commit "$HEAD_SHA" --out determinism/screens-fingerprints.json determinism/screens-1 determinism/screens-2 determinism/screens-3',
    ]);
    // Each comparison comes after its own renders.
    expect(firstRuns.indexOf(compares[0]!)).toBeGreaterThan(
      firstRuns.indexOf(loops[0]!),
    );
    expect(firstRuns.indexOf(compares[1]!)).toBeGreaterThan(
      firstRuns.indexOf(loops[1]!),
    );
    const upload = first.steps.find((s) =>
      s.uses?.startsWith("actions/upload-artifact@"),
    );
    expect(upload?.with?.path).toBe(
      "determinism/fingerprints.json\ndeterminism/screens-fingerprints.json\n",
    );

    const freshRuns = runsOf(fresh.steps);
    expect(freshRuns).toContain(
      'node scripts/render-screenshots.ts --kind gallery --commit "$HEAD_SHA" --out determinism/fresh',
    );
    expect(freshRuns).toContain(
      'node scripts/render-screenshots.ts --kind screens --commit "$HEAD_SHA" --out determinism/screens-fresh',
    );
    const download = fresh.steps.findIndex((s) =>
      s.uses?.startsWith("actions/download-artifact@"),
    );
    expect(fresh.steps[download]?.with).toEqual({
      name: "render-determinism-fingerprints",
      path: "determinism/",
    });
    // The fresh renders are compared with the first job's fingerprints, after the download.
    expect(fresh.steps.slice(download + 1).map((s) => s.run)).toEqual([
      'node scripts/compare-renders.ts --kind gallery --commit "$HEAD_SHA" determinism/fingerprints.json determinism/fresh',
      'node scripts/compare-renders.ts --kind screens --commit "$HEAD_SHA" determinism/screens-fingerprints.json determinism/screens-fresh',
    ]);
  });
});

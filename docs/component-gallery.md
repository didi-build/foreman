# Component gallery

Every Launchpad-derived repo includes a **component gallery**: a `/gallery` route that renders each registered component with its variants and props. Use it while building UI and while reviewing PRs.

## Who edits what

| Role          | `design/` (the brief, and option folders while exploring)                                                                                                           | `components/` and `screens/`                                                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Designer**  | Explore exactly two options, each in `design/<area>/<feature>/options/<name>/` with its components and screens; keep `design/BRIEF.md` up to date with Didi's pick. | After Didi's pick, move the picked option's components and screens here, then add the states, accessibility, tests and behaviour the screens do not show, without changing how an approved screen renders (ADR 0120). |
| **Developer** | No edits                                                                                                                                                            | Yes, only for non-design changes: props or tiny non-design wiring fixes                                                                                                                                               |
| **QA**        | Read only                                                                                                                                                           | Review the code, the new states, accessibility and tests. Never judge an approved screen's look: Foreman locks it pixel for pixel.                                                                                    |

The **`design/` tree is designer-only.** Developers wire components from the gallery into `src/` (or your app tree) and do not change `design/`.

For the design item's states and handoffs (the Designer's two options, Didi's pick, the screen lock, QA and the developer item), see [Design item flow](./design-workflow.md).

## Directories

| Path                 | Purpose                                                                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `design/`            | The brief (`design/BRIEF.md`), option folders while a design item explores, and older features' specs (`spec.md`); index in [design/README.md](../design/README.md) |
| `components/`        | Gallery components and `*.gallery.ts` metadata (variants, props, spec link)                                                                                         |
| `screens/<feature>/` | Screen entries, `<screen>.screen.tsx`, which the gallery finds by path (ADR 0120)                                                                                   |
| `gallery/`           | Gallery SPA (registry, layout, styles); not the app under `src/`                                                                                                    |

An older feature's gallery entry may import its spec markdown at build time for display.

## Add a component

1. Implement the component under `components/<name>/`. On a design item it comes from the option Didi picked, moved from its option folder (ADR 0120), with no spec.
2. Add `<name>.gallery.ts` exporting a `GalleryEntry` (see `components/example-button/example-button.gallery.ts`).
3. Register it in `gallery/registry.ts`.
4. Run `npm run build` and open `/gallery` locally with `npm run dev:gallery`.

An entry's `specPath` and `specMarkdown` are optional (ADR 0120 section 4): a component approved as part of a screen has no spec. CI's gallery bundle shoots every entry, with a spec or without (D-552).

## Add a screen (ADR 0120)

A screen is a whole page put together from the project's components and filled with realistic sample content. Each screen entry is one file, `screens/<feature>/<screen>.screen.tsx`, that exports `screen`, a `ScreenEntry` (`gallery/lib/types.ts`): its id `<feature>/<screen>` (the folder and the file's name), a title, the screen component and its sample props. See the sample, `screens/example/welcome.screen.tsx`.

The gallery finds screen entries by their path with Vite's glob import (`gallery/screens.ts`), so nobody edits a registry: every `screens/<feature>/<screen>.screen.tsx` and, while exploring, every `design/<area>/<feature>/options/<name>/screens/<screen>.screen.tsx`. A screen keeps its id when it moves from its option folder to `screens/<feature>/`. The gallery shows each screen after the components, at phone width, with a link that opens it alone (`/gallery?screen=<file>`). A screen file that exports no `screen` fails the gallery build.

## Local development

```bash
npm install
npm run dev:gallery   # Vite dev server with /gallery
npm run build         # Production asset build (also runs in npm run check)
```

Pull requests get no hosted preview (D-354). CI's `preview-check` job builds the gallery on CI's own machine, serves it on 127.0.0.1 and checks that it loads and serves the head commit; see the [deploy runbook](./runbooks/deploy.md).

## Screenshots for the visual comparison (D-242, D-250)

In the factory, CI takes screenshots of each gallery entry and variant at the PR head (the `gallery` bundle) and of every screen entry (the `screens` bundle, below). Until D-550 QA's visual comparison read the gallery and the exploration option pages under `design/<area>/<feature>/options/<name>/`. Since ADR 0120 slice 6c (D-552) CI renders no option pages, and nothing in the runner reads the gallery bundle: option capture and the screen lock read the `screens` bundle. The Council's visual call still looks for the old `options` bundle, so it refuses until it reads screens (N-130). Each bundle is one commit's PNGs with a `manifest.json`, version 2 for both kinds. For the gallery it lists each entry's `id` as `component`, the variant `name`, the file, its SHA-256 and its size, and it copies no spec (D-552). The runner checks the manifest strictly (`src/core/screenshot-manifest.ts`), and the render step checks what it wrote with the same reader. CI renders both bundles at the PR head (D-275 point 1, O-81). Before D-552 an option was a page that marked its components with `data-component` and `data-variant` (D-255), rendered into the `options` bundle and, for every option folder at the head, the `head-options` bundle (D-281, O-86), with each marked element's box as a region. The runner's reader still reads those two kinds, for the visual call.

The gallery has a render mode for these screenshots: `/gallery?entry=<id>&variant=<name>` shows only that entry's variant in a plain frame (`data-gallery-shot`), with animations and transitions off, and marks the frame `data-ready="true"` once the page's fonts have loaded (`gallery/shot-mode.ts`). The normal page marks each entry with `data-gallery-entry` and `data-gallery-spec` and each variant with `data-gallery-variant`, so the render step lists them without reading the registry. The render step, `node scripts/render-screenshots.ts --kind gallery|screens --commit <sha> --out <dir>`, renders at a 1280 by 800 viewport and device scale 1, in light mode with reduced motion, and refuses every request that leaves its local server. For `gallery` it builds the gallery and screenshots every variant's frame of every entry, with a spec or without (D-552). Any other `--kind` is refused (D-552). It then reads the manifest back with the runner's own check and fails on any mismatch. The Screenshots workflow (`.github/workflows/screenshots.yml`) runs it on each pull request inside Microsoft's Playwright image for the exact `playwright-core` version, pinned by digest, with that image's Chromium headless shell and fonts and fixed launch flags (`LAUNCH_ARGS` in the script), and uploads the bundles as `foreman-screenshots-gallery` and `foreman-screenshots-screens`. Each manifest also records the renderer: the image, which the workflow passes in `RENDERER_IMAGE` (none in a local run), and the browser's version (ADR 0120 section 6.2, D-540). Two more jobs check that the renderer is exact: one renders the gallery and the screens three times each, another renders them once more on a fresh machine, and `scripts/compare-renders.ts` compares the decoded pixels of every shot and fails naming the first that differs. To run the render step locally you need Playwright's Chromium headless shell at `playwright-core`'s revision (`npx playwright-core install chromium`). A local render can differ from CI's, whose browser and fonts are the image's.

### The screens bundle (ADR 0120 slice 2)

For `screens` the render step builds the gallery the same way and renders every screen entry it finds, each alone in the screen render mode (`/gallery?screen=<file>`): a 375 by 812 viewport (phone width), screenshot over the whole page's height, in light mode at device scale 1, with every control above. In this mode only it also freezes the clock, so `Date.now()` and `new Date()` give 2026-06-17T09:41:00Z for the whole render while timers keep running (Playwright's `clock.setFixedTime`), and seeds randomness, so `Math.random`, `crypto.getRandomValues` and `crypto.randomUUID` draw the same values in every render (an init script). Each screen renders in its own browser context. The step refuses a screen file under `screens/` or `design/` that the gallery's patterns do not find, and an entry whose id is not `<feature>/<screen>` from its path. Its manifest is version 2 (`src/core/screenshot-manifest.ts`): one entry per screen and render, with the screen id, the render's name (`phone`), the option it sits in (name and folder) or null for a screen under `screens/`, the PNG's file, SHA-256 and size, and the renderer. It holds no fingerprint: the runner computes each image's from the PNG. The gallery manifest is version 2 too since D-552. The workflow renders the screens after the gallery and uploads them as `foreman-screenshots-screens`; a screen that fails to render or upload fails the job (D-552). Option capture reads them (ADR 0120 slice 3, D-543, D-552): Didi picks from the screens in the item's feature's option folders, and the runner records each render's fingerprint, computed from the decoded PNG. The screen lock reads them at each later head (D-546).

After Didi approves an option, the folders of the options Didi did not pick are removed (D-515), and since D-550 no option folder may reach main, the approved one included (O-184): the screen lock keeps the approved screens' look ([docs/guards.md](./guards.md)). Each head the lock checks gets a comment on the pull request that shows the approved and head images of every screen that changed (ADR 0121, D-557).

See [ADR 0004](./decisions/0004-component-gallery.md) for hosting choices. [ADR 0005](./decisions/0005-preview-worker-isolation.md) (preview Worker isolation) is superseded by D-354.

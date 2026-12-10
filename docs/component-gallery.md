# Component gallery

Every Launchpad-derived repo includes a **component gallery**: a `/gallery` route that renders each registered component with its variants and props. Use it while implementing UI from approved specs and while reviewing PRs.

## Who edits what

| Role          | `design/` (spec files under `design/<area>/<feature>/`)                   | `components/` (gallery implementations)                                                   |
| ------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Designer**  | Create and update specs from the option Didi approved (no spec approval). | Build or update gallery components from the merged spec.                                  |
| **Developer** | No edits                                                                  | Yes, only for non-design changes: props or tiny non-design wiring fixes                   |
| **QA**        | Read specs                                                                | Verify gallery components match the approved spec (no second Didi approval on components) |

The **`design/` tree is designer-only.** Developers wire components from the gallery into `src/` (or your app tree) and do not change specs.

For Linear status names and handoffs (design ticket, developer counterpart, Didi's visual approval, QA), see [Design ticket flow](./design-workflow.md).

## Directories

| Path                       | Purpose                                                                                |
| -------------------------- | -------------------------------------------------------------------------------------- |
| `design/<area>/<feature>/` | Design specs (`spec.md` per feature); index in [design/README.md](../design/README.md) |
| `components/`              | Gallery components and `*.gallery.ts` metadata (variants, props, spec link)            |
| `screens/<feature>/`       | Screen entries, `<screen>.screen.tsx`, which the gallery finds by path (ADR 0120)      |
| `gallery/`                 | Gallery SPA (registry, layout, styles); not the app under `src/`                       |

Gallery metadata may import spec markdown at build time for display; specs remain designer-only at edit time.

## Add a component

1. Add an approved spec at `design/<area>/<feature>/spec.md` and list it in `design/README.md`.
2. Implement the component under `components/<name>/`.
3. Add `<name>.gallery.ts` exporting a `GalleryEntry` (see `components/example-button/example-button.gallery.ts`).
4. Register it in `gallery/registry.ts`.
5. Run `npm run build` and open `/gallery` locally with `npm run dev:gallery`.

An entry's `specPath` and `specMarkdown` are optional (ADR 0120 section 4): a component approved as part of a screen has no spec. Only entries with a spec are in CI's gallery bundle.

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

In the factory, CI takes screenshots of each gallery entry and variant at the PR head, and of each exploration option page under `design/<area>/<feature>/options/<name>/`. Until D-550 QA's visual comparison read them. Since ADR 0120 slice 6a (D-551) the runner reads only the `options` bundle, at option capture for options that are pages and for the Council's visual call, and the `screens` bundle (below); the kits stop rendering the `gallery` and `head-options` bundles in slice 6c. Each bundle is one commit's PNGs with a `manifest.json` (version 1): for the gallery, each entry's `id` as `component`, the variant `name`, the file, its SHA-256, its size and the entry's `specPath`, plus a copy of each spec file; for options, each option's name and folder, the page's file, hash and size, and the boxes of the components the page marks. The runner checks the manifest strictly (`src/core/visual-comparison.ts`). An option page marks each component by wrapping it in an element with `data-component="<name>"` and, where it has variants, `data-variant="<name>"`, using the gallery's names (the component's entry id and the variant's name, D-255). The step that renders the page records each marked element's box as a region (`regionFromMarker`); until slice 6a the visual comparison cropped the approved option by these regions. CI renders both bundles at the PR head (D-275 point 1, O-81). A third bundle, `head-options`, holds every option folder at the head, rendered in the same job as the gallery; the visual comparison cropped the approved option from it (D-281, O-86). Option names repeat across features, so it is unique by folder.

The gallery has a render mode for these screenshots: `/gallery?entry=<id>&variant=<name>` shows only that entry's variant in a plain frame (`data-gallery-shot`), with animations and transitions off, and marks the frame `data-ready="true"` once the page's fonts have loaded (`gallery/shot-mode.ts`). The normal page marks each entry with `data-gallery-entry` and `data-gallery-spec` and each variant with `data-gallery-variant`, so the render step lists them without reading the registry. The render step, `node scripts/render-screenshots.ts --kind gallery|options|head-options|screens --commit <sha> --out <dir>`, renders at a 1280 by 800 viewport and device scale 1, in light mode with reduced motion, and refuses every request that leaves its local server. For `gallery` it builds the gallery and screenshots every variant's frame of each entry that links a spec. For `options` it renders `index.html` in each option folder the pull request changes (`--changed-since <base sha>`), screenshots the whole page and records each `data-component` element's box. For `head-options` it does the same for every option folder tracked at the commit. An option folder of screens only (screen entries under its `screens/` and no `index.html`) is left out of both, since the `screens` bundle renders it; a folder with neither fails the step (D-545). It then reads the manifest back with the runner's own check and fails on any mismatch. The Screenshots workflow (`.github/workflows/screenshots.yml`) runs it on each pull request inside Microsoft's Playwright image for the exact `playwright-core` version, pinned by digest, with that image's Chromium headless shell and fonts and fixed launch flags (`LAUNCH_ARGS` in the script), and uploads the bundles as `foreman-screenshots-gallery`, `foreman-screenshots-options` and `foreman-screenshots-head-options`. Each manifest also records the renderer: the image, which the workflow passes in `RENDERER_IMAGE` (none in a local run), and the browser's version (ADR 0120 section 6.2, D-540). Two more jobs check that the renderer is exact: one renders the gallery and the screens three times each, another renders them once more on a fresh machine, and `scripts/compare-renders.ts` compares the decoded pixels of every shot and fails naming the first that differs. To run the render step locally you need Playwright's Chromium headless shell at `playwright-core`'s revision (`npx playwright-core install chromium`). A local render can differ from CI's, whose browser and fonts are the image's.

### The screens bundle (ADR 0120 slice 2)

For `screens` the render step builds the gallery the same way and renders every screen entry it finds, each alone in the screen render mode (`/gallery?screen=<file>`): a 375 by 812 viewport (phone width), screenshot over the whole page's height, in light mode at device scale 1, with every control above. In this mode only it also freezes the clock, so `Date.now()` and `new Date()` give 2026-06-17T09:41:00Z for the whole render while timers keep running (Playwright's `clock.setFixedTime`), and seeds randomness, so `Math.random`, `crypto.getRandomValues` and `crypto.randomUUID` draw the same values in every render (an init script). Each screen renders in its own browser context. The step refuses a screen file under `screens/` or `design/` that the gallery's patterns do not find, and an entry whose id is not `<feature>/<screen>` from its path. Its manifest is version 2 (`src/core/screenshot-manifest.ts`): one entry per screen and render, with the screen id, the render's name (`phone`), the option it sits in (name and folder) or null for a screen under `screens/`, the PNG's file, SHA-256 and size, and the renderer. It holds no fingerprint: the runner computes each image's from the PNG. The gallery, options and head-options manifests stay version 1. The workflow renders the screens after the gallery and before the options, and uploads them as `foreman-screenshots-screens`, so the `screens` bundle that option capture reads first is uploaded before the `options` bundle (D-545). The two screens steps continue on error, so a screen that fails holds back no other bundle, and the job's last step fails it. Option capture reads them (ADR 0120 slice 3, D-543): when the head's bundle holds screens in the item's feature's option folders, Didi picks from those, and the runner records each render's fingerprint, computed from the decoded PNG. The lock reads them in a later slice.

After Didi approves an option, the folders of the options Didi did not pick are removed (D-515), and since D-550 no option folder may reach main, the approved one included (O-184): the screen lock keeps the approved screens' look ([docs/guards.md](./guards.md)).

See [ADR 0004](./decisions/0004-component-gallery.md) for hosting choices. [ADR 0005](./decisions/0005-preview-worker-isolation.md) (preview Worker isolation) is superseded by D-354.

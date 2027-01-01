# 0120. Design track: Didi approves built screens, and Foreman locks them pixel-exact

- **Status:** accepted on 2026-12-09, when the pull request that added it merged (PR 306). Proposed on 2026-12-09 (D-539). Didi agreed the direction that day ("yes let's go this way. 2 options instead of 3 is good to start with."). Merging the pull request that adds this ADR accepts it. Each slice of the build plan is its own pull request. Slice 1 pinned the renderer and added the determinism check (D-540), in foreman and then in launchpad, foreman-app and form-trial. Slice 2 in foreman adds screen entries, the screen render mode and the `screens` bundle with manifest version 2 (D-541); the projects follow with a copy of the kit. Slice 3 in foreman: option capture reads the `screens` bundle's option screens, records each render's fingerprint and requires exactly 2 options (D-543). Before slice 5, the kit in foreman and then in the projects renders and uploads the `screens` bundle before the `options` bundles, and leaves an option of screens only out of the `options` and `head-options` bundles (D-545). Slice 4 in foreman: the runner records the pixel-exact lock of the approved screens as each head's `visual_comparison` in In QA review, from the ingest flow and the reconcile backstop, and does nothing for an item whose approved option has no screens (D-546, O-183). Slice 5a in foreman: the OpenCode wrapper removes the unpicked option folders when the approved folder was on the branch at the commit the run started from, so a run that moves it still has them removed; on today's track nothing changes, since the approved folder stays in place (D-547). The image built from its merge is pinned in `infra/kubernetes/settings/agent-runs.json` in a separate, later step that Didi reviews. Then the removal also accepts the approved folder when it is not at the start but a commit up to the start touched it, so a run that starts after an earlier one moved it still has the others removed (D-548); its image is pinned the same way. Slice 5b in foreman, the switch: Finishing design replaces Writing spec and Building components, guarded by `approved_screens_locked_on_head` into In QA review and by `option_folders_removed` at the merge; `qa:visual` leaves the task types and QA's bot file; the Designer's, QA's, Triage's and the Developer's instructions and the Designer persona's `needs_to_know` are rewritten; the fix round names the changed screens and the changed area; and a Finishing run gets the approved folder and not its capture commit (D-550, O-184). Slice 6a in foreman removes the old machinery's code: the visual run and its scheduling, `visual_refused`, the `cannot_tell` handling, the spec record and spec step, the gallery report, the wrapper's restore of the approved option and its design-only save, and the spike; migration 0041 removes the `qa:visual` route and output need that 0038 added (D-551). Slice 6b re-pins the agent images (`infra/**`). Slice 6c in foreman takes the `options` and `head-options` kinds, the option page render and the gallery's spec copies out of the kit, so CI renders only the `gallery` bundle (now version 2, every entry) and the `screens` bundle; option capture reads only `screens` and refuses at once a PR whose option folders hold no screen entry (D-552). The runner's reader keeps the two old kinds for the Council's visual call until it reads screens (N-130). Launchpad, foreman-app and form-trial follow with their kit copies.
- **Amended by:** [ADR 0142](./0142-draw-first-pick-on-a-live-picture.md) (D-678): a drawing that Didi shapes comes first, and the Designer builds one option. Today's track stays until its step 4 is built.
- **Date:** 2026-12-09
- **Related:** D-539, D-540, D-541, D-543, D-545, D-546, D-547, D-548, D-550, D-551, D-552, O-183, O-184, D-242, D-243, D-250, D-252, D-253, D-254, D-255, D-258, D-259, D-260, D-263, D-270, D-279, D-281, D-285, D-399, D-458, D-501 to D-504, D-512, D-515, D-521, D-523 to D-526, D-533, D-535 to D-538, N-116, N-123, N-126 to N-130, [ADR 0004](./0004-component-gallery.md), [ADR 0107](./0107-agent-dispatch-adapters.md), [ADR 0112](./0112-qa-runtime-github-access-and-independence.md), [ADR 0119](./0119-personas-and-tasks.md) open point 3

## Summary for Didi

**What changes for you**

- You get 2 options, not 3.
- Each option is real code: the project's own components, put together into real screens, drawn by CI.
- You pick one, as today, on the same form. Your pick approves those exact screens and the components in them.
- There is no spec step any more, and no picture for the Designer to copy.
- After your pick, the approved screens cannot change by accident. To change one later, you approve it again.

**What changes for the Designer**

- Exploring: build 2 options in the project's framework (React in our projects). Each option is a set of components plus one or more screens filled with realistic sample content.
- Finishing (a new step that replaces Writing spec and Building components): move the picked option's code to its permanent folders, then add what the screens never showed: loading, empty, error and offline states, accessibility, tests, and the screen's own behaviour (taps, focus, keyboard). It must not change how the approved screens look.

**What Foreman checks, in plain code, with no model**

- Exactly 2 options, each with at least one screen.
- When you pick, Foreman keeps a fingerprint of each approved screen image. A fingerprint is a short code computed from every pixel: change one pixel and the code changes.
- On every later commit, CI draws those screens again, in the same locked-down browser, at the same size. Foreman compares fingerprints. Every pixel must be the same. If not, the step does not pass, and the Designer is told which screen changed.
- At merge: CI green, QA's review passed, the approved screens identical, and no option folders left.
- QA still reviews the code, the new states, accessibility and tests. No model judges whether a screen "looks like" a picture.

**What this fixes**

- PR 10's "differs" came from comparing a component drawn inside a narrow phone column with the same component drawn alone at its own width. That comparison is gone.
- One source of truth: the screens you approved. No spec can drift away from them.

## Context

### How the design track works today

From `contracts/machine-2/design.yaml`, `docs/design-workflow.md` and `docs/guards.md`:

1. Ready for design exploration, then In design exploration: the Designer commits two or three static HTML pages under `design/<area>/<feature>/options/<name>/index.html` (in our projects the area is `gallery`), with `data-component` and `data-variant` marks (D-243, D-255). CI's Screenshots workflow renders them (`scripts/render-screenshots.ts`). The runner's option capture records one `screenshot` per option and opens Didi's `visual_approval` request (`src/core/option-capture.ts`, O-88).
2. Waiting for Didi: Didi answers on the Answer a request form (D-501, D-534). Approve moves the item into Writing spec.
3. Writing spec: the Designer writes `design/<area>/<feature>/spec.md` and writes the pick into `design/BRIEF.md` (D-535). The runner records `spec_paths` itself (D-503).
4. Building components: the Designer builds `components/<name>/` with gallery entries. The runner records the gallery's components (D-504). `spec_components_exist` checks every spec component was built.
5. In QA review: `qa:review`, then `qa:visual`, where a vision model compares the approved option's marked regions with CI's gallery shots (`src/core/visual-comparison.ts`, D-242, D-250, D-536). A `differs` is a QA fail (D-252).
6. Wrapper steps keep the PR in shape whatever the model did: remove unpicked options (D-515), restore the approved option's folder (D-523), save the work (D-526, D-538), save only `design/` on the spec step (D-535).

Rendering today is not pinned: the Screenshots job runs on `ubuntu-latest` with the Google Chrome on GitHub's runner (`--browser chrome`, `.github/workflows/screenshots.yml`, identical in foreman, launchpad, foreman-app and form-trial). D-281 works around that by rendering the approved option again in the same job as the gallery.

### What went wrong (2026-12-07 to 2026-12-09)

- **The comparison judged the wrong thing.** On foreman-app PR 10 (the chat screen), the visual comparison said `differs`. It was the item's third strike, so it escalated to the Council. Two Designer fix runs each used all 100 turns, and the item went to Didi. Rebuilding the exact image pairs from CI's bundles with the runner's own pair code (posted on didi-build/foreman-app#10 on 2026-12-09) showed the `differs` was mostly a false positive. The option page draws its components inside a phone column (the page is at most 375 px wide, about 344 px inside); the gallery's shot frame is `display: inline-block` (`gallery/gallery.css`), so each component renders at its own width in a 1280 px viewport. Text wraps differently and right-aligned parts collapse. Of the 12 pairs, those that match still had 35 to 45 percent of their pixels changed, so the pixel counts could not separate width from design. Two small real differences existed (a file tag's outline and text colour, and the running milestone's colour), and one option crop was clipped at the bottom.
- **Two sources of truth.** The spec step changed what Didi approved: on PR 10's spec run the Designer dropped "Locked: no web fonts" from the brief and locked spacing, corners and heading sizes that Didi had kept open (N-129). A spec and a picture can disagree, and the build has to satisfy both.
- **Static pages are not the product.** An HTML option can show what the framework's real components cannot do, and the build then translates it. Didi on D-458: "a lot that gets lost in translation between the design and the spec and then the final creation".
- **Shape fixes pile up.** D-515, D-523, D-526, D-533, D-535, D-536 and D-538 each patch one way the model broke the shape the old track needs.

### What Didi decided

Didi wrote on 2026-12-09: "the point of the spec is to make it easy and deterministic for the designer to build the UI based on the picture. it sounds like it's having the opposite effect. instead of trying to force the spec to work, I would like us to consider if there is another simpler way. maybe we don't need a spec, maybe there shouldn't be an "image" to build against. maybe the designer explores using the framework's components and when I approve it, it is me already approving the built components?"

Then, on the proposed direction: "yes let's go this way. 2 options instead of 3 is good to start with."

The principle, as on D-515 and D-523: Foreman, in plain code, enforces the shape and the rules, so the models do not need to remember them.

## Decision

### 1. States and moves

The design track becomes:

1. **Ready for design exploration** (Designer). Unchanged.
2. **In design exploration** (Designer). Two options, each real components plus screens, rendered by CI. The runner captures each option's screen images and opens Didi's request.
3. **Waiting for Didi** (Operator). Unchanged form and answers. Approve now also fixes the baseline: the approved option's screen images.
4. **Finishing design** (Designer), state id `finishing_design`. New. Replaces Writing spec and Building components.
5. **In QA review**, **Verifying on staging**, **Done**: shared with the code track, as today.

Moves, each in `contracts/machine-2/design.yaml`:

- Ready to In design exploration: unchanged.
- In design exploration to Waiting for Didi: `options_attached`, unchanged guard. Capture now reads the `screens` bundle and refuses any count but 2.
- Waiting for Didi to Finishing design: `approval_recorded`, unchanged. Its `next_step` run starts as it starts the spec run today (D-502).
- Waiting for Didi to In design exploration: `changes_requested_recorded`, unchanged.
- Finishing design to In QA review: `ci_green_on_head`, `approved_screens_locked_on_head` (new), `option_folders_removed`, `no_failed_qa_verdict_on_head`. Evidence `ci_run`, `visual_comparison`, `qa_verdict`. Slice 5b added `option_folders_removed` here (Didi's pick, O-184): right after the pick the head is the capture commit, where the lock already passes, and its PR still carries both options, so the item waits for the Designer.
- In QA review to Verifying on staging: today's merge guards, with `unpicked_options_removed` replaced by `option_folders_removed` (new). `qa_verdict_independent_on_head` is unchanged in code: on the design track it already needs a passing `visual_comparison` on the head, which is now the lock's.
- In QA review to Finishing design (QA fail): `qa_failed_with_findings`, `not_third_failed_round`. A lock that says `differs` on the head counts as a fail, as D-252 has it.
- Verifying on staging to Done (both moves) and the failed staging check back to Finishing design: unchanged guards.
- The Council's redo moves and the cancel moves: one each out of Finishing design, in place of the two removed states.

### 2. Gates

One Didi gate on the track, the visual approval, as today: Decision, Options, Feedback (D-254). Approve names exactly one option. A later slice adds a re-approval request for a deliberate change to a locked screen (section 6.7). Privileged paths and production keep their own gates.

### 3. What the Designer is told

Drafted for Didi's approval in slice 5 (model-facing wording). In short:

- **Exploring.** Build exactly two options in the project's framework, each in its own folder `design/<area>/<feature>/options/<name>/`, holding the option's new or changed components under `components/` and its screens under `screens/` as `<screen>.screen.tsx` files with realistic sample content in the product's words. Reuse the project's existing components and tokens. The options differ in structure, not colour alone. Plan each option first, as today, in a comment at the top of its main screen. No web fonts and no network. `npm run check` passes.
- **Finishing.** The input names the approved option and its locked screens. Move the option's components into `components/<name>/` (with their gallery entries) and its screens into `screens/<feature>/`, keeping each screen's id. Then add the states the screens do not show, as gallery variants or as new screens; accessibility; tests; and each screen's own behaviour. Write Didi's pick into `design/BRIEF.md` (moved here from the spec step, D-535). Never change how a locked screen renders; if it must change, stop and say so.
- Foreman removes the unpicked options' folders (D-515), saves the work (D-526, D-538) and opens the pull request, as today.

### 4. Where the code lives (proposed layout)

In each project made from Launchpad:

- `components/<name>/`: components and their `.gallery.ts` entries, as today. An entry's `specPath` becomes optional.
- `screens/<feature>/<screen>.screen.tsx`: a screen entry: an id `<feature>/<screen>`, a title, the screen component and its sample props. The gallery shows screens beside components. This settles ADR 0119 open point 3 (where screens live, how the gallery shows them, how they are checked).
- During exploration the same files sit inside the option folder. The gallery finds screen entries and option components by file pattern (proposed: Vite's glob import), so the Designer never edits a registry to show an option.
- `tsconfig.json`, ESLint and Prettier cover `screens/` and option folders. The `design/**/options/` line leaves `.prettierignore`: options are code now, and nothing compares their source.

### 5. What the runner records

All from GitHub and CI, never from an agent's words. No new evidence kind, gate kind or table, so no migration.

- **At capture** (In design exploration, CI done on the head): one `screenshot` per option, screen and render, from CI's `screens` bundle. Its payload adds the screen id, the render name, width, height, the PNG's SHA-256 and the raster fingerprint: SHA-256 over width, height and the decoded RGBA bytes, computed by the runner with its PNG adapter (`src/adapters/screenshots/png.ts`). Then one `visual_approval` request listing the 2 option names, as today.
- **At Didi's pick:** nothing new. Didi's approval names the option (`scope.option`), and that option's `screenshot` rows at the capture commit are the baseline.
- **At each head in Finishing design or In QA review:** one `visual_comparison` per head with `method: "pixel_exact"`, `pass`, `outcome` `match` or `differs`, and one entry per locked screen and render (component: the screen id; variant: the render name). Its shape is the one `readVisualComparison` already reads, so the merge guard, the QA fail move and the escalation count work unchanged. It names no run: the runner records it from CI's bundle, as it records the gallery report today (D-504).

### 6. The pixel lock

**6.1 Which screens.** Every screen of the approved option, each at each of its renders. The default render is one: phone width 375 px, full page height, light mode, device scale 1. A screen may declare more renders (dark, desktop) when the item's plan asks (open question 4). Components shown alone in the gallery are not locked: Didi approved screens. New screens and gallery variants added in Finishing are not locked; QA reviews them.

**6.2 Which renderer.** The Screenshots job runs inside a pinned container: Playwright's own image for the `playwright-core` version pinned in `package.json`, pinned by digest, using that image's Chromium (`--browser chrome` goes). The render step keeps today's controls: fixed viewport and scale, light colour scheme, reduced motion, animations off, caret hidden, UTC and en-US, only the local server reachable, fonts loaded before the shot. It adds, in the screen render mode: a frozen clock and seeded randomness (inferred: Playwright's clock control and an init script do this; slice 1 confirms), and fixed launch flags against machine differences (inferred candidates: `--disable-skia-runtime-opts`, `--font-render-hinting=none`, `--force-color-profile=srgb`). The manifest records the renderer (image digest and browser version). Fonts are the container's, so the lock proves what renders in Foreman's reference browser, not on a given phone.

**6.3 Baseline storage.** The state store, as append-only `screenshot` evidence holding each fingerprint (section 5). The PNGs stay in the capture commit's CI artifact for viewing and for locating differences, kept as long as the repository keeps artifacts (the workflow sets no retention, so GitHub's default applies). The lock needs only the fingerprints, so it still works after the artifact expires. Nothing is committed to the repository, so a pull request cannot edit its own baseline.

**6.4 How the baseline is taken.** At capture, for both options. Didi's Approve picks one; from then on that option's rows at its capture commit are the baseline. A later capture after Request changes supersedes the earlier rows; only the capture Didi approved counts (the request names its `captureCommitSha`).

**6.5 How each later head is checked.** When CI ends on a head of an item in Finishing design or In QA review, the ingest flow reads the head's `screens` bundle and records the lock; the reconcile pass is the backstop, as for the gallery report today. A head passes when, for every locked screen and render, the bundle holds exactly one render of that screen id (inside the approved option's folder before the move, in `screens/` after it), with the same width and height and identical RGBA bytes. No threshold. Fails closed, recording nothing and naming why: no bundle yet, a bundle from a pull request that changes the screenshot pipeline (D-279), unknown changed paths, a different renderer than the baseline's, or a screen rendered twice.

**6.6 On a mismatch.** In Finishing design, `approved_screens_locked_on_head` refuses the Designer's done report, and so does `option_folders_removed` while an option folder is left (O-184; the fix round then names the folders). The fix round's input names each changed screen and render, with the changed area from the existing deterministic diff (`src/core/visual-diff.ts`) when the capture artifact is still readable, and says to restore the look or stop and ask. It counts one failure per head, so repeats escalate to the Council, as option capture's refusals do (O-89). In QA review, the merge is refused and QA's report takes the fail move back to Finishing design, counted as a QA round.

**6.7 How Didi changes an approved screen on purpose.** Before the pick: Request changes, as today. After the merge: a new design item for that feature; its pick replaces the baseline for the screens it names. During Finishing: in the first version, the Designer stops (`needs_decision`), the Council asks Didi, and Didi can send the item back to exploration. A later slice adds one re-approval request: the runner shows the locked screen and its render at the head, and Approve takes the head's render as the new baseline. The same request covers a renderer pin change, which changes every baseline at once.

### 7. What QA does

- `qa:review` stays, with its browser over the pull request's own built site (ADR 0119 slice 5), where the gallery's screens and states can be opened at mobile width.
- QA's design-item rule changes: the approved screens are locked by Foreman, so QA never judges or fails their look; QA checks the acceptance criteria, the new states, accessibility, tests, scope and code standards, and that the option folders were removed on purpose (D-512, D-521, reworded).
- `qa:visual` goes: its task type, instructions, answer schema, image code and scheduling. Its routing entry and output need stayed in settings, unused, until slice 6a's migration 0041 removed them (D-551).

### 8. What stays the same

One branch and one pull request per item (D-220). The approval form (D-254). The Council's visual call on each approval (`council:visual`, D-263, D-270), still unrouted, to be shown the screen images; since D-552 it still reads the old `options` bundle, which no kit renders, so it refuses on a capture until it reads the screens bundle (N-130). D-279's rule that a pull request changing the screenshot pipeline gets no screenshots read. The developer counterpart (open question 1). The staging check and Done.

## Constraints

- The runner decides every move; agents only report. The lock is plain code in `src/core/` with no clock, randomness or file format: PNG decoding stays in the adapter (D-162, ADR 0101).
- No new credential: bundles are read with the runner App's existing `actions: read` (D-267, D-276).
- No migration, except slice 6a's 0041, which removes the `qa:visual` route and output need that 0038 added (D-551). Contract changes update `docs/spec.md` sections 4 and 9 and the consistency test in the same pull request (AGENTS.md section 7). Didi approves model-facing wording and privileged paths.
- The lock never asks a model.

## How success is judged

- Slice 1: the same commit renders to identical fingerprints 3 times in one job and again in a second job, in two repositories.
- Tests: identical renders pass; a one-pixel change, a size change, a missing or doubled screen and a renderer change each fail or refuse with their fixed reason.
- First real item on the new track (foreman-app's chat): Didi picks from 2 built options; the item merges with no Council round caused by a look check, and no lock failure on a head whose screens did not change.
- No `qa:visual` run after slice 5.

## Reasons

- **Rejected: fix the comparison** (render gallery shots at the option's column width). It removes this false positive, but a model still judges likeness, the spec can still drift, and the HTML page still is not the product.
- **Rejected: keep a spec, generated from the code.** It is a second copy of the truth, which is what Didi asked to remove.
- **Rejected: a pixel tolerance.** A threshold is a judgement call in disguise, and it lets small real changes through. If the pinned renderer is not exact, fix the source (open question 3).
- **Later fallback: Foreman renders in its own sealed browser** (N-116), if GitHub's hosted runners cannot be made deterministic.

## Consequences

- Easier: one Didi approval covers the shipped screens. One Designer run fewer (no spec run). No vision model cost or false fails. Less wrapper code (D-523, D-535's design-only save, the marker rules of D-533). The Developer gets components and screens that already work.
- Harder: exploration builds real code twice, so it may cost more turns (inferred; measured on the first items). The Designer must move the approved code after the pick. A renderer pin bump changes every baseline and needs Didi's re-approval. A design pull request that changes `package.json`, `package-lock.json` or `src/` gets no screenshots read under D-279, so its lock cannot pass (risk 2).
- Different: Didi's approval is of rendered code, not a mock-up. The gallery shows screens. The developer item's "Spec section" at Done (in the contract's text; no code writes it today, inferred from a search) becomes a list of the locked screens and component paths.

### What changes for earlier decisions

| Decision                                               | What happens                                                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| D-242, D-250                                           | The model comparison goes. D-242's "later: pixel baselines of approved components" comes first, for screens.             |
| D-243 rules 2 to 4, D-260                              | Rewritten: 2 code options; no spec; Finishing replaces building. `qa:visual` instructions go.                            |
| D-252                                                  | Kept for the lock's `differs`. Its `cannot_tell` path goes.                                                              |
| D-253, D-281, D-285                                    | Superseded: the approved folder no longer stays on main; no same-job re-render; options are code built with the project. |
| D-254, D-263, D-270, D-399, D-458                      | Kept.                                                                                                                    |
| D-255, D-533, D-536                                    | Superseded: no marks, no regions, no per-component pairs.                                                                |
| D-258, D-259, D-512, D-521                             | Kept in kind, widened: at merge no option folder remains at all.                                                         |
| D-501, D-502                                           | Kept; the moves now lead into Finishing design.                                                                          |
| D-503, D-504, D-523, D-524, D-525, D-537 (visual part) | Removed with what they serve.                                                                                            |
| D-515, D-526, D-538                                    | Kept. D-515's safety rule changes (slice 5a, D-547, D-548).                                                              |
| D-535                                                  | The brief update moves to Finishing; the design-only save goes.                                                          |
| N-123                                                  | Partly answered: the lock's result shown on the pull request is slice 7.                                                 |
| N-127                                                  | Moot: no spec step.                                                                                                      |
| N-128, N-129                                           | Stay open: the lock does not cover exploration overreach or the brief's text.                                            |
| ADR 0119 open point 3                                  | Settled by section 4.                                                                                                    |

## What is removed, reused and new

Details per file are in the inventory. In short:

**Removed.** States `writing_spec`, `building_components`. Guards `spec_edited_by_designer_only`, `scope_matches_plan`, `spec_components_exist`, and the `cannot_tell` part of `escalation_trigger_met`. Task type `qa:visual` (`contracts/task-types.yaml`, `contracts/bots/qa.yaml` task type, `task_instructions`, `output_schemas.visual`). Runner: `src/core/spec-record.ts`, `src/core/gallery-report.ts`, the plan and run parts of `src/core/visual-comparison.ts`, `src/core/visual-comparison-answer.ts`, `src/agent-images/claude-api/visual-comparison-answer.ts`, the `qa:visual` frame in `src/agent-images/claude-api/prompts.ts`, the visual scheduling in `src/core/ready-runs.ts` and `flows/lib/reconcile-steps.ts`, `visual_refused` in `src/core/stalls.ts` and `flows/daily-check.ts`, `src/adapters/screenshots/github-folders.ts`, `recordSpec` in `flows/lib/builder-runs.ts`, `flows/lib/gallery-reports.ts`. Wrapper: `src/agent-images/opencode/approved-option.ts` (D-523), the task file's `approvedOptionCommit` and `specStep`, and the design-only save in `save-work.ts`. Kits: the `options` and `head-options` kinds and option regions in `scripts/render-screenshots.ts` and `scripts/lib/screenshot-bundle.ts`, the spec copies in the gallery bundle (slice 6c in foreman, D-552; `src/core/screenshot-manifest.ts` keeps reading the two kinds for the visual call, N-130). `spikes/visual-model-test/`. Writes of `spec_paths` and the gallery `test_report` stop; their kinds and old rows stay (append-only).

**Reused.** States Ready, In design exploration, Waiting for Didi, the QA tail. Guards `options_attached`, `approval_recorded`, `changes_requested_recorded`, `qa_verdict_independent_on_head`, `qa_failed_with_findings`, `not_third_failed_round`, `design_spec_merged` (it reads only `merge_commit`; rename later), the merge guards. Evidence kinds `screenshot` and `visual_comparison`. `src/core/option-capture.ts` (reads the new bundle). `src/core/visual-answers.ts`, `src/core/builder-runs.ts` (`next_step`), `approvedOptionRecord`. `src/core/screenshot-pipeline.ts` (D-279). `src/core/visual-diff.ts` and the PNG adapter. `ScreenshotBundles` and `github-artifacts.ts`. The wrapper's save (D-526, D-538), unpicked removal (D-515) and format step (D-507). The ingest flow and reconcile backstop pattern of D-504. `qa:review` and its browser. The approval form and the Council's visual call.

**New.** State `finishing_design`. Guards `approved_screens_locked_on_head` and `option_folders_removed`. `src/core/screen-lock.ts` (fingerprint, compare, record) and its flow step beside today's gallery report step. The `screens` bundle kind in `src/core/screenshot-manifest.ts` (version 2, copied by every kit). The fix-round reason `screens_changed` in `src/core/task-input.ts`. Kits: screen entries and their render mode in `gallery/`, `--kind screens` in the render step, the pinned container in `.github/workflows/screenshots.yml`. Docs: this ADR, decision log rows, `docs/spec.md`, `docs/design-workflow.md`, `docs/component-gallery.md`, `docs/guards.md`, `docs/bot-files.md`, `docs/test-plan.md`, `docs/architecture/technical-architecture.md` section 3.2, and the same docs in Launchpad and its projects.

## In-flight items

**foreman-app PR 10 (chat).** Escalated to Didi with an open question (its text is not in the repositories); head `bb9d207`; nine chat components with gallery entries, `design/gallery/chat/spec.md` and the approved `plain-notes` option page are on it (read from the local repository's copy of that commit).

- Do not answer the escalation in a way that resumes runs: on the old track the merge needs a passing visual comparison, and the same width mismatch will keep saying `differs`, at up to 100 turns and 5 USD per Designer run.
- Recommended: Didi cancels the item with the cancel form (D-308). The Designer's close run closes PR 10; its branch and head stay on GitHub. After slice 5, the chat plan gets a new design item on the new track whose plan starts from `bb9d207`: option A composes the built plain-notes components into the chat screen and fixes the two small real differences; option B is an alternative. Didi picks, Finishing, QA, merge.
- Check first: if the chat's developer counterpart is blocked by this item, a cancelled blocker never reaches Done, so `blockers_done` would hold it for ever (`src/core/guards/dispatch.ts`). Cancel it too, and the Council re-plans both.
- Why not carry the item itself across: its approval is of an HTML page with no screen images, so the lock has no baseline, and its escalation returns it to the state it came from, which may be Building components, a state slice 5 removes.

**form-trial's design items.** PR 8 (How it works) and PR 12 (Questions) are squash-merged on main, with their components, `spec.md` files and approved `option2` folders. Their Foreman states are unknown from here (inferred: Verifying on staging or Done, the only states after a runner merge). One more item branch with Questions options and a spec, last changed 2026-12-02, is on the remote and not merged; its item's state is unknown.

- Recommended: no change to merged work. The next form-trial design item uses the new track.
- Before slice 5, confirm in the store that no form-trial item is in Writing spec or Building components or escalated from them. If the unmerged Questions item is still open, cancel it as superseded by PR 12, after the same counterpart check.

## Build plan

Each slice is one pull request (per repository where it touches several), safe to merge alone. The track works end to end after slice 5. "Privileged" means a path Didi must approve: `db/migrations/`, `.github/**`, `infra/**`, `flows/windmill.yaml`. "Model-facing" means wording an agent reads, which Didi approves.

1. **Prove pixel-exact rendering.** Smallest step, and it answers the biggest risk first. The Screenshots job runs in the pinned Playwright container with that image's Chromium and the fixed flags; a check renders the gallery 3 times in one job and once more in a second job and compares fingerprints. Today's track keeps working and gets steadier renders. Repositories: foreman (the kit's source), launchpad, foreman-app, form-trial. Tested by the check itself on each repository's pull request and by `test/render-screenshots.test.ts`. Privileged: `.github/**`.
2. **Screens in the kit.** Foreman first (`src/core/screenshot-manifest.ts` version 2, `scripts/`, `gallery/`), then launchpad, foreman-app, form-trial: screen entries, the screen render mode at 375 px, `--kind screens` and its `foreman-screenshots-screens` artifact, `specPath` optional, `tsconfig.json` and ESLint scope. Old kinds untouched; the `.prettierignore` line waits for slice 6, while old HTML options may still be in flight. Tested by unit tests of the bundle and manifest and a render test with a sample screen. Privileged: `.github/**` (the new workflow step).
3. **Capture reads screens.** `src/core/option-capture.ts`: when a head has a `screens` bundle with option screens, record one `screenshot` per option, screen and render with its fingerprint, and require exactly 2 options; otherwise capture as today. No effect until a Designer makes screens. Tested by `test/option-capture.test.ts` and the capture flow tests.
4. **The lock, recorded.** `src/core/screen-lock.ts` and its step in the ingest flow and reconcile backstop. It records only for an item whose approved option has screen rows, so it does nothing on today's items. Tested by unit, flow and database tests (pass, one pixel, size, missing, doubled, renderer, pipeline pull request).
5. **The switch**, in two pull requests.
   - 5a. D-515's safety rule in the OpenCode wrapper: remove the unpicked folders when the approved folder was on the branch at the run's start, so moving it in Finishing does not stop the removal. Safe on today's track. Tested by `unpicked-options.test.ts`. The image built from its merge is then pinned in `infra/kubernetes/settings/agent-runs.json` (privileged).
   - 5b. Contracts (`finishing_design`, the two new guards, the removed states and guards), `docs/spec.md` sections 4 and 9 with the consistency and walkthrough tests, `qa:visual` out of `contracts/task-types.yaml` and the QA bot file, the Designer, QA, Triage and Developer instructions and the Designer persona's `needs_to_know`, and the fix-round and QA input sentences in `src/core/task-input.ts`. Precondition: 5a's pin is live, and no item is in, or escalated from, Writing spec or Building components. Model-facing: yes, and a spec change Didi approves (AGENTS.md section 7).
6. **Remove the old machinery.** Everything under "Removed" above, its tests and docs, the Messages API and OpenCode image changes with their re-pins (privileged: `infra/**`), the comments in `flows/windmill.yaml` that name the visual run and gallery report (privileged), and in each kit the `options` and `head-options` steps and the `.prettierignore` line (privileged: `.github/**`).
7. **Later: the lock's result on the pull request** (N-123). CI also renders the approved commit's screens in the same job; the runner computes the diff with `src/core/visual-diff.ts`; how the diff images reach the pull request is its own decision.
8. **Later: re-approval** of a deliberate change to a locked screen, and of a renderer pin change (section 6.7). Adds a move from Finishing design to Waiting for Didi. Model-facing: the request's text.
9. **Later, if open question 2 is yes: the lock after merge** for every later pull request in the project.

## Risks

1. **Rendering may not be exact** across GitHub's hosted machines even in a pinned container (CPU-specific drawing code). Slice 1 measures it before anything depends on it. Fallback: render on Foreman's own nodes (N-116).
2. **D-279's path list blocks some design pull requests.** It lists all of `src/`, plus `package.json` and `package-lock.json` (`src/core/screenshot-pipeline.ts`), so a design item that touches app code under `src/` or adds a dependency gets no screenshots read and cannot pass the lock. Mitigation: narrow `src/` to the kit's own copied files in slice 2 (a D-279 change for Didi), and make a new dependency in a design item a stop-and-ask. The narrowing is done (D-544, after slice 2): the list names the three files under `src/` the render script runs, and a test holds it to the render step's imports.
3. **The move after the pick** is model work. The lock and `option_folders_removed` catch a wrong move, and the fix round names it. If models often fumble it, a plain-code move in the wrapper (like D-515) is a follow-up.
4. **A change from main** (a dependency bump merged into the branch) can change locked screens through no fault of the item. The lock refuses it like any change; the diff of slice 7 shows where it came from, and the Designer stops for Didi.

## Open questions

1. **Who wires data?** The direction lists "wiring" in the finish step; today a developer counterpart wires components into the app (D-458, Triage's rule). Recommended: Finishing does each screen's own behaviour and its props and events; data and API wiring stay with the developer counterpart, whose pull request then works under the lock (question 2).
2. **Does the lock outlive the item?** Recommended: yes, later (slice 9). Each later pull request in the project then keeps merged screens identical, comparing its head with its base rendered in the same job, so a dependency bump on main does not fail unrelated items. Until then the lock covers the design item's own pull request.
3. **If renders differ by a few pixels between runs, allow a tolerance?** Recommended: no. Slice 1 must show identical renders; if hosted runners cannot, render on Foreman's own nodes rather than loosen the rule.
4. **Which renders are locked?** Recommended: every screen at phone width (375 px) in light mode; dark mode or desktop only when the item's plan asks, each one more locked image.

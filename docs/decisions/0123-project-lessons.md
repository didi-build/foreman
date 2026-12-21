# 0123. Short lessons per project, after work that went wrong

- **Status:** accepted on 2026-12-14, when the pull request that added it merged (PR 339). Proposed on 2026-12-14 (D-564, D-565). Didi approved drafting it on 2026-12-12 ("Yes, let's do all") and chose option A for both choices on 2026-12-14 ("Model writes, shown at once"). Merging the pull request that adds this ADR accepts it. Each slice of the build plan is its own pull request.
- **Date:** 2026-12-14
- **Related:** D-410, D-459, D-468, D-469, D-553, D-554, D-555, P-11, P-17, P-18, P-19, [ADR 0112](./0112-qa-runtime-github-access-and-independence.md), [ADR 0117](./0117-weekly-model-test-set.md) and its amendment of 2026-12-12, [ADR 0119](./0119-personas-and-tasks.md) slice 3a

## Summary for Didi

**What you get**

- When an item goes wrong and is then put right, Foreman writes one short lesson for that project: what went wrong, and what to do next time. The things that count as going wrong: QA failed a pull request that later passed, an escalation was answered, or you corrected a bot (an answer or a decision that overrode what a bot proposed).
- Later Developer and Triage runs in the same project see the newest lessons that fit their role, in their short summary, marked as unreviewed.
- The daily check lists new lessons. You can retire one with one action; nothing else is needed from you.
- Lessons become the evidence RSI Level 1 needs later (P-17): a lesson that keeps coming back points at a bot file or a check worth changing. Foreman never changes a bot file from a lesson by itself.

**What you chose** (2026-12-14)

1. Who writes a lesson (D-564): a short model run on a cheap route, from the runner's own records.
2. When a lesson reaches runs (D-565): at once, marked unreviewed, to the Developer and Triage only.

**What is not in it yet**

- Lessons from one project seeding another ("ghost" lessons, N-133). Backlog.
- Any lesson in QA's input. QA stays independent of the builder's view (ADR 0112) until there is evidence it would help.

## Context

On 2026-12-12 Didi compared Foreman with MOSAN (Sagnelli et al., "An autonomous agentic framework for cross-campaign generalization and sensor shift adaptation", Mach. Learn.: Sci. Technol. 7 (2026) 055009). MOSAN ends each cycle with a summarizer that writes a short "lesson", and the next cycle starts from it. Foreman's runs are already isolated and talk only through the state store, as MOSAN's phases talk only through its ledger. What Foreman lacks is the lesson: a run starts from the records of its own item (ADR 0119 slice 3a) and the project's decisions (D-468), but nothing carries forward what went wrong on other items.

What exists today:

- A Developer run sees the most similar items of its project (D-410: shared paths and words, no embeddings), its own item's decisions, runs and moves. On rework it sees only the latest return reason.
- QA sees earlier verdicts on the same item, never the builder's report (ADR 0112).
- Triage sees the project's decisions and its roadmap (D-469).

The evidence for a need is still thin. The retry spike of 2026-12-12 found that since QA verdict comments began (about 2026-12-05), none of 10 items failed QA twice, and all 5 first-round failures passed on round 2. That measured repeat failures on one item. Lessons aim at a different repeat: the same kind of mistake on a different item of the same project, which no current record carries. Real projects have not run long enough to show how often that happens. So this ADR keeps the first build small, makes every lesson visible and retirable, and says up front how it will be judged and when to switch it off.

Not adopted from MOSAN: its graph memory with learned Q-values and its ranker trained by reinforcement learning. They conflict with D-410 (no knowledge graph), and the paper does not test whether they help on their own.

## Decision

1. **A lesson is a small record per project.** A new table `factory.project_lessons`: project, the item and the trigger record it came from, the trigger kind (`qa_fail_fixed`, `escalation_answered`, `didi_correction`), the role it is for (`developer` or `triage`), the paths it names (at most 5, from the item's scope), the text (at most 400 characters: what went wrong and what to do next time), who wrote it (model and route, or `template`), created at, and a status (`unreviewed`, `kept`, `retired`). A lesson is never edited in place: a better one replaces it and the old one is retired.
2. **The runner decides when a lesson is written, never a model.** After the item's state moves on from the trigger (the pull request passed QA after a fail, the escalation was answered and the item moved, the correcting decision was recorded), the runner writes at most one lesson per trigger. An item that ends cancelled writes none. The writer reads only runner records: QA's verdict and findings (each finding's file, lines and note; never the builder's report, which ADR 0112 keeps apart), the escalation's question and answer, and the decision's text. Never `agent_report`, `docs_note`, a transcript, a cost or anything D-468 already keeps out of runs.
3. **Who writes the text (D-564, Didi chose A on 2026-12-14).**
   - **(A, chosen)** A short model run, task type `lesson`, on the cheapest route that passes the weekly test for Triage, with a fixed JSON answer (`lesson`, `role`, `paths`) checked by the runner like every other answer. About one cent a lesson. Its input is the records above, quoted as data.
   - **(B, rejected)** A fixed template from the structured fields only, no model: for example "QA failed `test/truncate.test.ts` (lines 4 to 9); it passed on the next head." Free and fully predictable, but it says what happened rather than what to do next time, which is the useful half.
4. **When a lesson reaches runs (D-565, Didi chose A on 2026-12-14).**
   - **(A, chosen)** At once, marked unreviewed. A new section of the short summary (`src/core/run-context.ts`), "Lessons from this project", gives `developer:code`, `developer:infra` and `triage` runs the newest lessons for their role that share a path with the item (Developer) or are newest (Triage): at most 5, within 1,500 characters taken from the existing bound, each with its date and its status. A retired lesson never appears. QA, the Council and the Designer get no section.
   - **(B, rejected)** Only after Didi marks it `kept`. Safer, but a lesson that waits for review helps nobody until Didi reads the daily check, and the review becomes a chore.
5. **Didi keeps control without a chore.** The daily check lists the day's new lessons with a link to retire each. Unreviewed lessons need nothing: they stay until retired or until the project holds 30, after which the oldest unreviewed lesson is retired on each new one. `kept` lessons are never retired automatically. A setting turns lesson writing and the section off for every project (the kill switch).
6. **Lessons are evidence for RSI Level 1, not a self-change.** A lesson only adds text to later runs of its own project. It never edits a bot file, persona, threshold or check, which stay in the protected set (P-18) and change only through Didi's approval (P-17, P-19). When Level 1 is built, lessons that recur across items are one of the signals it reads to propose a change.
7. **The weekly test is unaffected and stays the yardstick.** The weekly cases hold no project records, so their runs see "No records yet." in the new section, as they do for decisions today. A pull request that adds or changes the section touches `src/core/run-context.ts`, which the holdout check guards (D-554), so it cannot also change a holdout case.

## Constraints

- **D-410:** no graph, no embeddings, no learned ranking. A lesson is picked by role, shared path and date only.
- **D-468:** a run reads only its own project's records. Lessons never cross projects (N-133 decides that later).
- **ADR 0112:** QA never sees a lesson, and the writer never reads the builder's own report.
- **P-18 and P-19:** nothing in this ADR changes a bot file, check or threshold. The writer's route, its prompt and the section's bounds are settings or contracts changed by pull request.
- **Data:** lessons are project data, like decisions. The writer is told to name files and what went wrong, not people. The data map (`docs/privacy/data-map.yml`) gets the new table in slice 1.
- **Cost:** with option A, about one cent a lesson. A busy project might make 10 a week, so well under a dollar a month per project.

## How success is judged

- **Repeat mistakes on new items go down.** Measured per project from the store: the share of QA failures whose finding files match an earlier fixed failure of the same project, and the same for escalations on the same question. Compared over the first 8 weeks of real project work with lessons on against the weeks before (or against a project with them off).
- **No harm to first-pass quality.** QA's first-round pass rate and the weekly test's open and holdout results (D-555) do not drop after the section is turned on. A drop is a reason to switch it off and ask Didi.
- **Didi rarely needs to retire one.** If Didi retires more than a third of new lessons in a month, the writer is not good enough: switch to option B or off.
- **Switch it off** if after 8 weeks of real work repeat mistakes have not gone down. The table stays, as evidence for RSI.

## Build plan

1. **The table and the writer.** Migration for `factory.project_lessons`, the store port and the Postgres adapter, the runner's triggers (decision 2), the model writer (decision 3), the kill switch setting, the data map entry. Tests: each trigger writes exactly one lesson, a cancelled item writes none, the writer's input carries none of the excluded records, the answer check refuses an oversized or malformed lesson.
2. **The section in runs.** `run-context.ts` gives the section to the Developer and Triage (decision 4), inside the existing bound; QA's gather stays as it is. Its own pull request, since the holdout check guards this file.
3. **The daily check line and retire action.** The new lessons with a retire link; the 30-lesson cap.
4. **The measurement.** A store query for the repeat-mistake share in "How success is judged", shown weekly in the daily check once a project has 4 weeks of work.

## Reasons

- **Small and reversible first.** One table, one section, one switch. Turning it off leaves every run as it is today.
- **The runner decides, the model only words it.** Keeping the trigger deterministic means a lesson exists only when the records show something actually went wrong and was put right.
- **Unreviewed but visible, by default.** MOSAN's lesson helps because the next cycle reads it at once. Marking it unreviewed, keeping it short, capping how many runs see, and making retirement one click keeps that benefit without asking Didi to approve each one.
- **Not QA.** QA's value is an independent second look (ADR 0112). A lesson written from the builder's side of an earlier failure would pull QA toward the builder's view.

## Consequences

- A new task type `lesson` and its route; the weekly test does not cover it, since it is short and its output is shown to Didi daily.
- The short summary grows by at most 1,500 characters for the Developer and Triage, taken from the existing bound, so the total input does not grow.
- The daily check gains one line per new lesson.

## Open points

- **N-133: lessons across projects ("ghost" lessons).** MOSAN seeds a new domain with hints from similar past ones, flagged and never saved into the new domain's memory. For Foreman: give a new project's first runs a few kept lessons from similar projects, flagged as from elsewhere, never stored in the new project. Waits until two real projects have kept lessons, and needs a change to D-468.

## Sources

- Sagnelli Domenico et al., "An autonomous agentic framework for cross-campaign generalization and sensor shift adaptation", Mach. Learn.: Sci. Technol. 7 (2026) 055009 (the summarizer, the single ledger, ghost nodes, the Q-value memory).
- The retry spike of 2026-12-12 (GitHub QA verdicts on foreman-app, form-trial and rehearsal since about 2026-12-05).

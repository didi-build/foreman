# 0125. Make the app a chat first: one main chat, threads for ideas, and a dashboard

- **Status:** accepted on 2026-12-22, when the pull request that added it merged (PR 368). Proposed on 2026-12-22 (D-572 to D-579). Didi set the direction on 2026-12-22 by trying a tap-through prototype. Merging the pull request that adds this ADR accepts it, with option A for each of the four choices below unless Didi says otherwise. Nothing here is built.
- **Date:** 2026-12-22
- **Related:** D-011, D-117, D-230, D-266, D-271, D-273, D-307, D-396, D-397, D-400, D-403, D-404, D-409, D-454, D-462, D-463, D-464, D-483, D-488, D-498, N-135 (foreman PR 365, open), [ADR 0102](./0102-state-api-hosting-and-agent-auth.md), [ADR 0106](./0106-agent-execution-environment.md), [ADR 0115](./0115-foreman-app.md), [ADR 0116](./0116-planning-chat.md), [ADR 0119](./0119-personas-and-tasks.md)

## Summary for Didi

**What you get**

- The app opens on one main chat with Foreman, for all projects. You can ask what needs you, what is running or what it cost, and the answer comes back as cards.
- An idea opens its own thread, where the personas plan it with you. The main chat stays free, so several ideas can move at once.
- A plan card expands where it is and stays up to date: what you settled, the steps, the sub-tasks and the reasons.
- A dashboard with Needs me, List and Board, an Insights page, settings for everything and for each project, and a developer log.

**Four choices (recommended first)**

1. **What "Build it" means.** Today you submit a plan, then approve the same plan again on a Windmill page.
   - A (recommended): your tap on "Build it" is the approval. One tap, and work starts. Plain code checks that it is you and that the plan is exactly the one on the card. The model can never do it.
   - B: keep the second approval on Windmill for version 1. Nothing about approvals changes, but every plan needs two taps in two places.
2. **What reasoning you see while something is built.** Today Foreman keeps only a builder's final report.
   - A (recommended): the builder writes a short note at each step, and Foreman keeps it. It costs a little more per run, and it is what the builder says it is doing, not proof.
   - B: show only what is kept today: the plan talk, the Council's views, review results and each step's state. Nothing new to build, but a long build looks silent.
3. **What a project can set for itself in version 1.**
   - A (recommended): pausing the project. Everything else is shown, and changed under the overall settings.
   - B: also its own alert time and its own number of failed tries, as the prototype shows. More to build before you can use the app.

4. **Which insights come with version 1.** You asked for costs, metrics, reports, scans, model tests and a developer log.
   - A (recommended): costs, the daily report and the developer log. Foreman already has their records, and they are what you need while the chat is being built. Scans and model tests come right after, and metrics last, since nothing works those numbers out yet.
   - B: all of them. The chat then waits for work that does not help it run.

If you agree with all four recommendations, merge the pull request or answer "A".

**What it costs.** A chat with personas costs more than ADR 0116's 0.80 dollars, by an estimated 0.15 to 0.30 for a typical one. This is a guess until real chats are measured.

## Context

ADR 0115 and ADR 0116 planned the chat as one conversation per project, with a single Council voice, a plan card pinned at the top, and the dashboard views as a later part. Foreman was to build the screens itself (D-498). Its design runs stalled, and on 2026-12-22 Didi chose to have the app built directly until the full system runs.

Didi then tried several looks and layouts. These are Didi's words that set this direction, all from 2026-12-22:

- "I think I would like an orchestrator intake agent type chat to help manage the projects, the spaces, the threads that run underneath everything."
- "the first thing we open is a chat interface with the cards that need to pop up will pop up. But like a very nice like messenger interface. I want it to feel snappy."
- "Based on what I'm saying, it can pull in other personas and it'll become like a group chat. And once we settled on it, then it'll like do the builds".
- "when I click on the plan in chat, I'd like it to expand in place instead of opening a new screen. dynamically updated and shows progress and sub tasks and thinking/reasoning".
- "when we start discussing with other personas, I think a thread should open because now the chat is blocked by the current task."
- "let's give them different 'profile photos' aka blob characters."
- "there should be overall settings and per project settings".

Didi called the prototype with the messenger and the group chat "really really good". Didi has not yet reacted to the threads, characters and settings in it, nor picked the final colours.

## Decision

1. **One main chat, then a thread per idea (D-572).** The app opens on one conversation with Foreman across all projects. It answers questions about state with cards and takes in ideas. It works out which project an idea belongs to, and asks when it is not clear. An idea opens a thread in that project when the first persona joins. Each thread has its own queue, so a slow answer in one never holds up another. The main chat shows each thread's state and whether it needs Didi. This replaces "each conversation belongs to one project" in D-396: a thread belongs to one project, the main chat to none.
2. **Planning is a group chat (D-573).** Product leads (D-462). The Developer, the Designer and Quality join when the idea needs them, each with a one-line reason, recorded as D-464 asks. One question at a time, with choices to tap (D-401), whoever asks it. The Developer gives a view on every plan before the plan card appears, and the Designer does when the work touches the UI, which keeps D-463's cast for a plan. Only the four personas that exist take part.
3. **"Build it" approves the plan (D-574, choice 1).** The tap submits the plan and is Didi's approval of it, in one step. It replaces the separate approval request of D-266 for plans sent from the app. The runner still records `plan_accepted` itself (D-230). The Windmill form and its approval stay as they are. Other approvals (design picks, privileged paths, production) stay on Windmill in version 1, and their cards link there.
4. **The plan card is live, and expands in place (D-575).** One component shows a piece of work in the main chat, in its thread and on the dashboard. Closed, it shows the project, the title, progress and what is happening now. Open, it adds what was settled, the steps, the sub-tasks and the reasons. This replaces ADR 0116's pinned card that opens full screen.
5. **Reasons are recorded notes, not raw thinking (D-576, choice 2).** A builder may leave a short note when it starts or finishes a sub-task. Each is one line of at most 300 characters, with known secret values removed, and there is a limit on notes per run. The card labels them with the persona's name. The model's raw reasoning and tool output are not kept or shown: ADR 0106 deletes them with the pod, and that stands.
6. **The dashboard comes with version 1 (D-577).** Needs me, List and Board, filtered by project. D-397 placed these views after the chat. The main chat's cards need the same reads, so the views add little.
7. **Insights and a developer log (D-579, choice 4).** Insights is its own page in the menu, apart from the dashboard: costs, metrics, reports, scans and model tests, each a card that opens in place and says what it does not cover. The developer log sits in the settings, lists technical events newest first, and lets Didi copy one to debug it. Both only read. Neither ever shows a secret, a token or an approval link.
8. **Settings, overall and per project (D-578, choice 3).** The rule when the two differ:
   - A project's own value wins for that project. A project with no value follows the overall one.
   - "Pause everything" always wins.
   - A project can only be stricter on safety, never looser. Approving plans, picking designs and production releases always need Didi, and no setting turns that off.
   - Money is overall only, since the daily total is what matters (D-117).

The personas get blob characters as profile pictures. The final colours and typefaces are picked on this layout in `foreman-app` and are not part of this ADR.

## What the settings hold

| Setting                                  | Level   | Today                                                                                                                | Version 1                   |
| ---------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Pause everything                         | Overall | `kill_switch`                                                                                                        | Change it                   |
| Pause this project                       | Project | Does not exist                                                                                                       | New                         |
| Tell me when a build is stuck            | Overall | `stall_phone_alert_after_minutes` holds the time. No alert is sent yet: stall alerts are deferred (N-135, in PR 365) | Change the time             |
| Failed tries before the Council steps in | Overall | `failure_threshold`                                                                                                  | Change it                   |
| Daily spending call                      | Overall | `daily_spend_call_usd` holds the amount. The call itself is not built                                                | Change the amount           |
| Trusted documentation sites              | Overall | `trusted_docs_hosts`                                                                                                 | Show                        |
| Package registries                       | Project | `package_registries`                                                                                                 | Show                        |
| Production needs approval                | Project | `projects.prod_requires_approval`                                                                                    | Show, locked                |
| Personal data, hosting, file storage     | Project | The project's settings file and `projects`                                                                           | Show                        |
| What the team remembers                  | Project | Decided (D-404), not built                                                                                           | Read and delete             |
| Own alert time and failed tries          | Project | Does not exist                                                                                                       | Later, unless choice 3 is B |

A setting whose alert is not built says so on the screen, so Didi never relies on an alert that does not come.

## What the insights and the log hold

| Part          | What Foreman has today                                                                                              | Missing                                                                                                            | When             |
| ------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------- |
| Costs         | The cost of each run, with its project, bot and model (`runs`)                                                      | Totals by day and project. Chat costs, until the chat runs. Hosting, which is kept by hand in `docs/costs.md`      | Version 1        |
| Reports       | The daily check, each morning at 6:00 Toronto time (D-319)                                                          | Reading it in the app: past checks are kept only as Windmill results. A weekly report does not exist               | Version 1, daily |
| Developer log | Runs, moves, GitHub deliveries, scans and test jobs, each in its own table                                          | One list of them. The steps inside a run (ADR 0106 deletes them), apart from choice 2's notes. Service logs        | Version 1        |
| Scans         | A daily scan with six fixed checks that a project agrees with itself, such as broken links in its documents (D-299) | Security and dependency checks. The scan does not look for either; GitHub's Dependabot proposes dependency updates | Next             |
| Model tests   | Repeated tests of candidate models for QA, Triage and the Council (ADR 0117)                                        | Any automatic test for the Designer and the Developer. Their models were compared by hand                          | Next             |
| Metrics       | The records behind them: moves, runs, review rounds and answers                                                     | The numbers. The scorecard of ADR 0114 section 4 is decided and not built                                          | Last             |

The model tests' held-back cases show as totals only, as in the daily check (D-554).

## How it is built

- **Server side.** The service of ADR 0115 decision 5, in the cluster under `/api`, stores the main chat, the threads and their messages. A thread names its project and, once built, its idea. Each conversation is a stream the app resumes from its last event.
- **Two readers, kept apart.** The service reads items, runs, costs and open requests for the signed-in person and draws the cards from them. The planning model does not get that access: D-273 (3) stands for threads. The main chat's model gets one new read, a short status list across projects (title, state, whether it needs Didi, cost), returned as data and never as instructions. It changes nothing.
- **The approval.** The card carries the plan's version and a hash of its content. "Build it" is a request from the browser to the service, with the session, which plain code checks. The service then asks the runner to record the submission and the approval of that exact version. A changed plan makes the tap fail and shows the new card. The tap carries an idempotency key, so a retry on a bad network approves once.
- **The model calls.** All personas in a thread share one cached prompt, and each persona's own text comes after it, as in D-483. The chat stays on Claude Sonnet 5.5 (D-400).
- **Step notes.** The OpenCode image offers one small tool that sends a note to the state API with the run's own token. A note never moves an item, and a lost note never fails a run.
- **Insights and the log** are read-only routes of the service. Costs add up `runs.cost_usd` when asked. The developer log merges the recent rows of the tables above by time, by a fixed list of fields, so a new column never shows by accident. No model reads either.
- **Steps on the card** come from the item's transitions and evidence, never from the notes. A step shows as done only when the runner recorded it.

## Constraints

- No model can approve, submit, pause or change a setting. Each is a tap by the signed-in person, checked by plain code.
- Everything a model reads is data, never instructions, including step notes and other threads.
- Notes and chats hold no secret and no personal data beyond Didi's own words. The data map gets an entry for the chats and the notes before either is stored.
- New tables, the project pause and the wider approval path are privileged changes Didi reviews.
- Nothing stops a chat for cost (D-011). Each thread shows its running cost.
- Changing a build that has started is not in version 1. A message in its thread offers to open a new one.

## Order of the work

1. This ADR.
2. `foreman-app`: Didi picks the look on this layout, and pull request 26 is reworked to it, still on sample data behind the one client module.
3. `foreman`: the service with sign-in, stored chats and threads, and the status read. The app shows real items on the dashboard, with costs, the daily report and the developer log (choice 4).
4. Live planning: the main chat and the group chat in threads.
5. "Build it", and the live card following real work.
6. Step notes from the builders, after the builder stalls are fixed.
7. Settings that can be changed, and the project pause.
8. Scans and model tests in Insights, then metrics once the scorecard is built.

Each slice is its own pull request and something Didi can try. Items 3 to 8 each start with a design note that names their routes and tables. The new credentials are Didi's gate (ADR 0115).

**Later:** answering other approvals in the app, pausing or redirecting one build, a project's own alert settings (choice 3), and the Security and Privacy and the Cost personas (D-456).

## How success is judged

- Didi sends two ideas in a row from a phone, and both threads move without waiting for each other.
- Didi's own message shows at once, before any answer from the server.
- A settled plan starts with one tap, and exactly once on a bad network. A plan changed after the card was drawn is not approved by that tap.
- Whatever waits for Didi shows in the main chat and in Needs me, and both show the same list.
- An open card changes within a few seconds of the runner recording a move.
- The week's cost in Insights matches the sum of the recorded runs, and a failed run can be found and copied from the developer log without opening Windmill or the database.
- With a project paused, nothing new starts there and other projects go on.
- The measured cost of a typical thread is compared with the estimate below.

## Consequences

- Conversations are no longer one per project, so the notes file of D-404 is written when a thread ends.
- The approval path widens to the app's own service (choice 1). A stolen session could approve a plan. It still could not approve a production release, a privileged change or a new credential, which stay on their own gates.
- The estimate behind the cost: about 10 to 20 extra persona calls in a typical thread, each reading about 60,000 cached tokens and writing about 600, at the prices in `docs/costs.md` section 8, comes to roughly 0.15 to 0.30 dollars.
- More reads and one more writer reach the state store, so the service's identity is wider than the planning token's.

## What changes for earlier decisions

| Decision               | What happens to it                                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------------------------- |
| D-396                  | One conversation per project becomes one main chat and a thread per idea. Plan, submit and follow stay    |
| D-397                  | The views come with version 1 instead of after it                                                         |
| D-266, D-273 (2)       | For plans sent from the app, "Build it" is the approval, with choice 1 A. The rest stays                  |
| D-273 (3)              | Kept for planning. The main chat's model gets one status read                                             |
| D-402, D-406           | The card expands in place instead of full screen. Editing a part by hand stays                            |
| D-463, D-464           | Kept, and used in the live chat as well as in the Council's own discussions                               |
| D-498                  | Screens first on sample data stays. Claude builds them directly with Didi, not through Foreman's own flow |
| ADR 0106 (transcripts) | Kept. Step notes are a new, short record, not a transcript                                                |

## Open points

- Where past daily checks are kept so the app can list them.
- Whether scans should also cover security and dependencies. That is a new kind of scan and its own decision (O-12).
- How long chats, threads and step notes are kept, and how they go when a project is removed (D-411).
- Whether approving a plan asks for the passkey again after a long idle time.
- What "Pause this project" does to a run already going. Proposed: it finishes, and nothing new starts, as "Pause everything" is worded in the prototype.

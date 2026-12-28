# 0135. Plans that wait for other plans

- **Status:** proposed on 2026-12-28 (D-630 to D-636). Didi asked for it; merging its pull request accepts how it is done.
- **Date:** 2026-12-28
- **Related:** D-164, D-329, D-576, D-598, D-600, D-603, [ADR 0125](./0125-chat-first-app.md), [ADR 0128](./0128-live-planning.md), [ADR 0129](./0129-build-it-and-settings.md)

## Summary for Didi

- When a plan needs other work first, Product writes that into the plan, and you approve it with the same "Build it".
- The plan then waits, and starts by itself once that work is done. The app is told what it waits for, so it can show "Blocked" on one plan and "Holds up" on the other.
- If the work it waits for is cancelled or rejected, the plan does not start on its own. You decide: start it anyway, or leave it.
- **What it needs from you:** one migration and one Platform apply, as with every change to the app's service.

## Context

Foreman knows which item blocks which, but only inside one plan. Triage writes those links when it splits a plan. Between plans there is nothing: two approved plans start side by side, also when the second builds on the first.

Didi, 2026-12-28, on the app's menu and threads: "maybe some are blocked and/or being blockers for another plan."

The app cannot show what Foreman does not know, so this comes first.

## Decision

1. **A plan names the work it waits for (D-630).** The draft in a thread may carry `waitsOn`, up to five ids of other work, in the same project or another one. It is part of the plan that "Build it" approves by its hash (ADR 0129). A plan that waits for nothing leaves the field out, so the hash of every earlier plan stays the same.
   - Product writes it, from lists that the service gives the thread. The service refuses an id that is not in them, the plan itself, and any work that waits for this plan, so two plans cannot wait for each other.
   - Rejected: `blocks` edges between the items of two plans. The items do not exist until Triage has split both plans, and an edge has no place in what Didi approves.
2. **The runner keeps the tap until that work is done (D-631).** `takeThreadBuilds` leaves out a tapped plan whose named work is not done. No idea is made and no model is called while it waits. The deploy and run-end flows look again after they move work, and the reconcile pass is the safety net.
   - Rejected: accepting the plan and holding its items. Triage would split it against code that is about to change.
3. **One place says how work stands (D-632).** `src/core/plan-waits.ts` answers `open`, `done` or `ended`, for the runner and the app alike. Done means that every item that was not cancelled is Done. Ended means that the idea was rejected or parked, or that every item was cancelled.
   - Didi's marks count first ([ADR 0134](./0134-close-plans-and-archive-projects.md)). "Already done" is done and "Won't do" is ended. Unfinished work in an archived project is ended while the project is archived.
4. **Ended work does not start the plan (D-633).** Nothing was built, so the plan's reason to wait still stands. Didi says how to go on. "Start it anyway" is a row in the new table `factory.chat_early_starts`, sent to `POST /works/start-anyway`. It is taken only for a plan that Didi has already approved, and it also works while the other work is still open.
5. **The app is sent what still holds a plan up (D-634).** Each piece of work carries `waitsOn`: the id, the title, and whether that work ended. Done work is left out, and the list is empty once the plan has started. The app works out "Holds up" from the same list.
6. **The personas see the ids (D-635).** A thread is given the ids of the project's other work, and the titles and stages of unfinished work in other projects. The main chat already sees all of it (ADR 0128).
7. **"Start it anyway" asks for no passkey (D-636).** It starts only what Didi approved, so D-599 applies.

## Constraints

- No model can start a plan or skip a wait. Only Didi's tap does.
- What a plan waits for is fixed after the tap, like the rest of the plan (D-600).
- The app's role gets one more table to add to, and still changes none of Foreman's records.
- The pauses still hold: a freed plan waits for them too.

## How success is judged

- A tapped plan that waits makes no idea until the named work is done, and then exactly one.
- Work that was cancelled or rejected leaves the plan waiting until Didi starts it.
- The hash of a plan without `waitsOn` is what it was before this change.
- Two plans cannot be made to wait for each other.
- An app that does not know `waitsOn` works as before.

## What changes for earlier decisions

| Decision        | What happens to it                                                            |
| --------------- | ----------------------------------------------------------------------------- |
| D-598, ADR 0129 | "Build it" still starts the flow at once. A plan that waits is left for later |
| D-600           | Kept. What the plan waits for is fixed too                                    |
| D-603           | A thread also reads the titles of unfinished work in other projects           |

## Open points

- Didi cannot add or remove what a plan waits for by hand. Asking Product in the thread does it, until the tap.

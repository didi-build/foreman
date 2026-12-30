# 0134. Close plans and archive projects in the app

- **Status:** proposed on 2026-12-28 (D-625 to D-628). Didi asked for it and agreed to the drawings; merging its pull request accepts how it is done.
- **Date:** 2026-12-28
- **Related:** D-308, D-411, D-580, D-599, D-601, D-606, [ADR 0125](./0125-chat-first-app.md), [ADR 0126](./0126-app-server.md), [ADR 0129](./0129-build-it-and-settings.md), [ADR 0131](./0131-answer-requests-in-the-app.md), [ADR 0133](./0133-request-cards-that-say-what-happens.md)

## Summary for Didi

- You can close a plan in the app, as "Won't do" or "Already done", with a reason if you like. Its open steps stop and it no longer asks you anything.
- You can archive a project. It disappears from the app with its plans, and its work stops. Its code, its site and its past costs stay. With your fingerprint, your phone archives its GitHub repository too.
- You can take both back at any time, and the work goes on where it was.
- A step that is running when you close or archive finishes first. A pull request that is open stays open on GitHub.
- **What it needs from you:** nothing new, but for the repositories a one-time setup on your phone (`docs/runbooks/first-hosting.md`, step 13).

## Context

On 2026-12-28 eight requests waited for Didi, all for work that no longer mattered. Stopping each one took a run of the cancel flow on Windmill (D-308), and a cancel cannot be undone. Projects made only to test the system fill the lists too, and nothing takes them away.

Didi, 2026-12-28: "maybe we should have a way in the app to resolve a task/mark as \"wont do\". and also archive projects (there are some projects that were created simply to test the system)".

Foreman's Cancelled state does not fit. It is final, and a step that waits on a cancelled step waits forever, because only Done counts as done there.

## Decision

1. **Closing is a mark beside Foreman's records, not a move (D-625).** `POST /closures` adds one row to the new table `factory.app_closures`: the plan or the project, the mark, Didi's reason and the time. The newest row counts, and `reopened` takes back the one before. No item changes its state.
   - Rejected: the cancel (`src/core/cancel.ts`). It stays for work that must end for good, as "Stop this work" on a request (D-620) and on Windmill.
   - Rejected: a list in a setting, as `paused_projects` is. A mark has a reason and a time, and the lists grow.
2. **Didi closes a whole plan, never one step of it (D-626).** Steps wait on each other only inside one plan, so closing the whole plan leaves nothing waiting on it. "Already done" and "Won't do" stop the same work. They are kept apart because a plan that waits on another one needs to know the difference, once plans can do that (planned as ADR 0135).
3. **The runner leaves closed and archived work alone (D-627).**
   - It starts no agent run and merges nothing for it. The checks sit next to the project pause's, inside the same admission (`src/core/runs.ts`, `src/core/merge.ts`).
   - It takes no waiting tap on "Build it" for it, scans no archived project, and sends no push alert about either.
   - The daily check lists none of it as waiting, blocked or stalled. What moved and what it cost still show.
   - A run that is going finishes, as in a paused project.
   - Open requests stay open in the records and are not shown. After a reopen they ask again.
4. **The app is told, and hides nothing by itself (D-628).** A closed plan is sent with its mark, reason and time and with no requests. An archived project's plans are not sent. The project itself is, with the time it was archived, so that Settings can restore it and Insights can name its past costs. The personas in the chat see that a plan is closed, but not Didi's reason, and do not see archived projects in the list of projects.
5. **Archiving a project also archives its repository on GitHub, from Didi's phone (D-657, 2026-12-29).** Restoring brings the repository back.
   - GitHub allows this only with "Administration: write", which can also delete a repository. The runner App keeps doing without it (D-346).
   - A GitHub App of its own, `foreman-archiver`, has that permission and nothing else. Its private key is only on Didi's phone, in Android's protected key store. No program can read it back, and each use asks for Didi's fingerprint.
   - The phone calls GitHub itself. Foreman's service only says which repository belongs to a project, and holds no key, locked or open.
   - Rejected: the permission on the runner App, because its key works all day without Didi. Rejected: a key stored here and locked with a passkey, because our own web page could then ask that passkey to open it, and a hacked server decides what that page does.
   - An archive made on the web leaves the repository as it is until Didi opens the app on the phone, which shows what is out of step. How the app does it is foreman-app's ADR 0010.

## Constraints

- The app's role adds rows to this one table and changes none. The runner only reads it.
- No model can close or archive anything. Only a signed-in tap does.
- No passkey is asked at the tap (D-599): nothing is deleted or released, and one tap takes it back.
- No log holds Didi's reason.

## How success is judged

- Closing the last stale plan empties "Needs me" without a visit to Windmill.
- No run starts and nothing merges for a closed plan or in an archived project, and both start again after a reopen with nothing else to do.
- Closing twice adds one row.
- The app's role still can change nothing in Foreman's own records, checked against a real database.

## What changes for earlier decisions

| Decision        | What happens to it                                                                              |
| --------------- | ----------------------------------------------------------------------------------------------- |
| ADR 0129        | Its open point "Cancelling a build from the app" is answered by closing. The cancel stays final |
| D-308           | Kept, for work that must end for good                                                           |
| D-411           | Kept. Archiving is not removing: a project's records and resources all stay                     |
| D-601           | Kept. A pause is for a while and shows the project; an archive hides it                         |
| D-580, ADR 0126 | The role gets one more table to add to. It still changes nothing                                |

## Open points

- A closed plan's open pull request stays open on GitHub until Didi closes it there.
- An archived project's site keeps running and may cost money. Taking it down is a removal (D-411).
- One step of a plan cannot be closed. If Didi needs that, the steps that wait on it need an answer first.

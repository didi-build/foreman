# 0139. A new project from the chat

- **Status:** accepted on 2026-12-30 (D-658 to D-661). Didi chose "In the chat" on 2026-12-29 and approved the picture of it on 2026-12-30 ("yes it looks good").
- **Date:** 2026-12-30
- **Related:** D-164, D-434, D-435, D-438, D-542, D-592, D-597, D-598, D-599, [ADR 0118](./0118-one-approval-projects.md), [ADR 0122](./0122-project-r2-bucket.md), [ADR 0128](./0128-live-planning.md), [ADR 0129](./0129-build-it-and-settings.md)

## Summary for Didi

- You describe an idea in the main chat. When it needs a project of its own, Product answers with a card: the name, one line on what it is for, the web address, and whether it holds personal data and stores photos or files.
- To correct the card, you say what is wrong. Product answers with a new card, and the old one can no longer be tapped.
- "Create project" is your one approval. The card then shows what is made: the database, the code repository, the web address and the first version of the site.
- About a minute after the tap, a thread opens for the first plan. It starts with your own words.
- If something stops, the card says so. "Try again" does only what is missing.
- The app does not ask for your passkey at the tap, as with "Build it". Anyone holding your unlocked, signed-in phone could create a project. It would be empty, public and easy to see.
- The form on Windmill stays, as a second way in.

## Context

One approval creates a whole project since ADR 0118, but Didi gives it on a Windmill form with five boxes, away from the app where the idea was described. A form in the app would ask the same five questions. In the chat, the team can fill them in from what Didi said.

The app's service can only add rows to its own tables. It cannot create anything on Cloudflare or GitHub. "Build it" already shows how a tap reaches the runner (ADR 0129): a row, a start of one flow, and the reconcile pass as the safety net.

## Decision

1. **Product proposes, and plain code checks (D-658).** The main chat's form gets the field `newProject`: the short name, the display name, the purpose, the two answers, the first idea's title, and how many of Didi's messages hold that idea. The project file's own rules apply (`src/core/project-entry.ts`), a short name that Foreman already has is refused, and the model hears why. The card is stored on Product's message, which never changes. So the message's id names exactly what Didi saw, and no hash is needed.
   - Personal data is "yes" unless Didi's words rule it out, as the form's box is ticked by default (D-435).
   - A proposal cannot come with choices or with a thread in another project.
2. **The tap is a row, and the runner acts on it (D-659).** `POST /projects/create` names the message. Under the main chat's lock, the service checks that it holds a proposal and that no newer proposal exists, then adds a row to `factory.project_taps`. The runner takes it in the flow that takes the other taps, and in the reconcile pass. It runs the same code as the Windmill form (`src/core/new-project.ts`), with every check that has.
   - Each row is one try. "Try again" adds the next one, and only after the last one stopped. So nothing is tried again without Didi, apart from a try that broke off in the middle.
   - A try that is under way is left alone for 15 minutes. Two flows at once would otherwise start the same setup twice.
   - While Foreman is paused or in a dry run, the tap is kept.
   - A name that turns out to be taken cannot be tried again. Didi tells Product another one.
   - Rejected: a Windmill token for the service that can start the form. The form takes its values as input, so a service on the internet could then create anything, and no record would tie it to Didi's tap.
3. **The runner writes down what is made (D-660).** `factory.project_tap_events` gets a row when each part is there, and the card is worked out from the rows. The web address is there once its name answers a public lookup. The first version is there once the site serves a build of the project's CI.
   - The form does not wait for those two, so later runs look for them. After a tap the service starts the flow again after 3, 6, 10, 20 and 40 minutes, until the site is there. That is at most six Windmill runs for a project (D-164).
   - The try has stopped when the repository's setup failed, or when the site is still missing after an hour. The runner keeps looking after that, so a late site still completes the card.
   - Rejected: letting the service look at the site itself. It has no way out to the internet, and should not get one for this.
4. **The first thread opens once the project is recorded (D-661).** The service opens it, with the words the proposal kept, and the thread has the id of the proposal's message. So it opens once, whatever restarts. Product then asks its first question while the rest is still being made.
   - Rejected: opening it at the tap. A thread belongs to a project, and until the record is there the name may still turn out to be taken.

## Constraints

- No model can create a project. The chat's instructions say that only the tap does.
- The route needs the session and the app's own origin, as every other one.
- No new credential, token right or monthly cost. The flow already reads what the form reads.
- The form's own rules stay in one place. The chat adds no second check of what a project may be.

## How success is judged

- A described idea becomes a project from one tap, with the same records as one made with the form, and a thread that starts with Didi's words.
- Two taps, two flows at once and the reconcile pass together make one project and one thread.
- A tap on an older card creates nothing.
- With `kill_switch` on, the tap is kept and nothing is made until it is off.
- After a stop, "Try again" completes the same project.
- The app's role can write no event, and neither role can change or remove a row, checked against a real database.

## What changes for earlier decisions

| Decision     | What happens to it                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------ |
| D-434, D-435 | The one approval may also be the tap in the app. The Windmill form stays, with the same code behind it |
| D-598        | The flow of the app's taps also creates projects. The service's token can still start only that flow   |
| D-592        | The main chat's form gets one more field                                                               |

## Open points

- Deleting a project. It can only be archived (ADR 0134).
- A project's own keys, such as its model key, are still separate steps.

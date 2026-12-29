# 0137. Show the team and how it works in the app

- **Status:** accepted on 2026-12-29 (D-651). Didi asked for the page and picked its layout from three drawings.
- **Date:** 2026-12-29
- **Related:** D-455 to D-458, [ADR 0119](./0119-personas-and-tasks.md), [ADR 0126](./0126-app-server.md)

## Context

Didi, 2026-12-29: "I think we should have a screen (and items on the side menu) for the "team" where we can see each persona's roles/tasks/instructions as well as seeing how they would work together (the plan item workflow)".

All of it exists, in the persona files, the bot files and the state machines. Those are written for models and for the runner. Didi has said before that the bots' raw wording is hard to follow.

## Decision

1. **The page is made from the files the runs read.** What a persona cares about most, what it never does, its limits and its full instructions are taken from `contracts/personas/`, `contracts/bots/` and `contracts/chat.yaml`. The full instructions are the same text a run gets, word for word.
2. **Only the short words are new.** `contracts/team-guide.yaml` holds each member's role and tasks, and the steps of a plan, in plain words. No model reads it.
3. **A test keeps those words true.** `test/team-guide.test.ts` fails when a persona has no entry, and when a state that someone owns has no step or has a step with another owner. So a new persona or a changed workflow cannot merge without the page.
4. **It has a route of its own, `GET /api/app/team-guide`.** The instructions are long and change only with a new image. The workspace is sent again after every change.
5. **It is for reading only.** Instructions change through a pull request that Didi approves (ADR 0119).

## Constraints

- Didi's session is needed, as for all data. The files hold no secret and no personal data.
- The app shows the members that the service sends. It leaves out one it does not know yet, so either side can be released first.

## Rejected

- **Text written in the app.** It would be a second copy that nobody has to update.
- **The runner's whole bot file reader in the app's image.** It brings the run manifests and the egress proxy along. A small reader takes the two parts the page needs, and the test holds both readers to the same result.

## What this gives up

- The page shows what the app service's image was built with. After a change to the instructions, it is right again once that image is live.
- The test checks owners and states. It cannot tell whether a sentence is still a good summary, so a reviewer has to.

## How success is judged

- Didi can say from the page who does what on a plan, and when it is Didi's turn.
- Adding a persona without its entry fails CI.

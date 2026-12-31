# 0129. "Build it", the settings Didi can change, and pausing one project

- **Status:** accepted on 2026-12-22 (D-597 to D-601). It settles how ADR 0125 items 5 and 7 are built. Slice 5a is built in pull request 398, and slice 7a in the one after it, which also corrects item 6.
- **Date:** 2026-12-22
- **Related:** D-117, D-164, D-230, D-254, D-266, D-274, D-307, D-333, D-501, D-574, D-578, D-580, D-592, D-593, [ADR 0104](./0104-state-store-schema.md), [ADR 0125](./0125-chat-first-app.md), [ADR 0126](./0126-app-server.md), [ADR 0128](./0128-live-planning.md)

## Summary for Didi

- You tap "Build it" on a ready plan, and work starts within about half a minute. The tap is your approval of exactly the plan on the card. If the plan changed in the meantime, nothing starts and the app shows the new card.
- The thread stays the place for that piece of work. Its card turns from a plan into the live build.
- After the tap the plan is fixed. You can still ask questions in the thread. To change something, you bring a new idea.
- "Pause everything" and "Pause this project" act at once, even when Windmill is down. Work that is already running finishes its step, and nothing new starts.
- You can also change three numbers: when a stuck build alerts you, how many failed tries bring in the Council, and the daily spending call.
- The app does not ask for your passkey again when you tap. Anyone holding your unlocked, signed-in phone could start a build or pause Foreman. They could not release to production, which stays on Windmill.
- **What it needs from you:** one more Windmill token, which can start only the new flow. Without it a tap still counts, but the build starts at the next two-hourly pass.

## Context

A plan reaches Foreman today through `POST /plans` or a Windmill form. The runner then opens an approval request, Didi answers it on another page, and the runner moves the idea into Plan accepted and starts Triage.

The app's service has its own database role. It reads Foreman's records and can only add rows to the app's own tables (ADR 0126, ADR 0128). It does not reach Windmill. The reconcile pass, which picks up anything missed, runs every two hours.

Foreman reads `kill_switch` from the settings before each step. It has no way to pause one project.

## Decision

1. **The tap is a row, and the runner acts on it (D-597).** `POST /works/build` names the thread, the plan's version and its hash. In one transaction, under the conversation's lock, the service checks that this is the newest plan, that it is ready and that the hash is right. Then it adds one row to the new table `factory.chat_builds`. A thread has at most one, so a second tap changes nothing.
   - The runner then takes the same steps as for any other plan, with the same code: it records the submission, opens the approval request, and answers it with Didi's tap. Every guard on the way into Plan accepted still holds, and the runner still writes `plan_accepted` itself (D-230). The answer's record says that it came from the app, and the submission names the plan's hash.
   - The runner checks the hash against the stored plan again before it submits.
   - **The idea gets the thread's own id.** So the app finds the build of a thread without a second table, and a repeated start cannot make a second idea.
   - Didi's answers in the thread go along as the submission's answers, each with the question it followed.
   - Rejected: letting the service write ideas and decisions itself. That would give a service on the internet the rights of the runner.
2. **The service starts one Windmill flow (D-598).** After the row is stored, it starts `f/foreman/build_from_chat`, which takes every tap not yet taken, through the existing Windmill proxy, with a token of its own that can start only that flow. If the start fails, the reconcile pass takes the tap. While Foreman is paused or in a dry run, the tap is kept. When Didi lifts the pause in the app, the service starts the flow again.
   - Rejected: a flow that looks for taps every minute. It would use about 43,000 Windmill runs a month (D-164).
   - Rejected: sharing the state API's token. It can start only the plan approval flow, and two services would hold one credential.
3. **No passkey at the tap (D-599).** The session is enough. A build costs money and can be paused, and nothing it makes reaches production without Didi's approval on Windmill. This settles the open point of ADR 0126. Asking again after a long idle time stays possible later without changing anything stored.
4. **After the tap the plan is fixed (D-600).** The personas are told so. Their form has no plan, no settled points and no choices to settle, so they can explain and nothing more. For a change they suggest a new idea in the main chat.
5. **Settings are changed in the database, through one narrow function (D-601).** `factory.app_change_setting(key, value)` runs with its owner's rights. The app's role may call it and still cannot write the settings table. The function takes a fixed list of keys and refuses anything else and any value outside its bounds:

   | Key                               | Values                     |
   | --------------------------------- | -------------------------- |
   | `kill_switch`                     | true or false              |
   | `paused_projects`                 | one project, paused or not |
   | `stall_phone_alert_after_minutes` | 5 to 1,440, whole          |
   | `failure_threshold`               | 1 to 10, whole             |
   | `daily_spend_call_usd`            | 1 to 1,000                 |
   - Each change is in the settings log, as every change is, with `didi:app` as its author.
   - It goes around Windmill on purpose. A pause that waits for the thing it should stop is not a pause. This changes one line of ADR 0126, which said that every later write goes through the runner. It still does for Foreman's work: ideas, items, decisions and runs.
   - Since 2026-12-31 a second function changes the model of a tested job ([ADR 0132](./0132-insights-graphs.md), D-667). This one still refuses the routes.
   - Rejected: a direct right on the settings table. The role could then turn off dry run or change a model's route.

6. **A paused project starts nothing new.** The new setting `paused_projects` lists project ids. For a project in it, the runner starts no agent run, merges no pull request and takes no tap on "Build it". A run that is already going finishes and its result is recorded, with the move it asks for. Its next step waits. The overall pause always wins, and a project cannot undo it.
   - Rejected: refusing every move, as the kill switch does. A run reports its result once, so a move refused at that moment would be lost after the pause. The kill switch does not have this problem, because it also stops the runs.
   - After a pause, taps start again at once. The project's other work goes on at the next reconcile pass, within two hours, as after the kill switch.

## Constraints

- No model can build, pause or change a setting. The chat's instructions keep saying where Didi does it.
- Both routes need the session and the app's own origin, as every other one.
- The three numbers keep the names the settings have. A number whose alert is not built says so in the app (ADR 0125).
- `dry_run` cannot be changed from the app.

## Order of the work

- **5a.** The table, the tap, the runner's flow, and the thread that becomes the live card. Then the token's place in the cluster.
- **7a.** The function, the routes for the settings, and the project pause.

Item 6, the builders' step notes, waits until the builder stalls are fixed, as ADR 0125 says.

## How success is judged

- A ready plan becomes an idea in Plan accepted from one tap, with the same records as a plan approved on Windmill.
- A tap on an old version starts nothing. Two taps, a repeated flow and the reconcile pass together make one idea.
- With `kill_switch` on, a tap is kept and nothing starts until it is off.
- A paused project starts no run and merges nothing, a run that was going keeps its result, and the other projects go on.
- The app's role can change none of the other settings, checked against a real database.

## What changes for earlier decisions

| Decision        | What happens to it                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| D-266           | For plans from the app the request is opened and answered in one step. The Windmill form stays           |
| D-580, ADR 0126 | The role gets one more table to add to and one function. The service may start one flow through Windmill |
| D-578           | Built as decided. The project pause is the only setting of a project that can be changed                 |

## Open points

- Cancelling a build from the app. It stays on Windmill for now.
- Answering design picks and other requests from the app (ADR 0125, version 1.1). Settled by [ADR 0131](./0131-answer-requests-in-the-app.md).

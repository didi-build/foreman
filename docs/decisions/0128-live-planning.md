# 0128. Live planning: how the chat runs, what it stores and what it reads

- **Status:** accepted on 2026-12-22 (D-591 to D-596; D-602 and D-603 added the same day with slice 4b). It settles how ADR 0125 item 4 is built. Slice 4a is built in its first two pull requests (PR 394 and the one after it).
- **Date:** 2026-12-22
- **Related:** D-117, D-162, D-230, D-273, D-396, D-400, D-401, D-403, D-404, D-405, D-409, D-411, D-462, D-463, D-464, D-483, D-498, D-531, D-572 to D-576, D-583, N-125, [ADR 0114](./0114-model-evaluation-routing-and-tiers.md), [ADR 0116](./0116-planning-chat.md), [ADR 0119](./0119-personas-and-tasks.md), [ADR 0125](./0125-chat-first-app.md), [ADR 0126](./0126-app-server.md)

## Summary for Didi

- You write in the app, and Foreman answers in a few seconds. Your message is stored before anything else happens, so it is never lost, even when the model is down.
- The main chat knows every project's state. When you bring it an idea, it opens a thread for that idea. In the thread Product asks you one question at a time, and the Developer, the Designer and Quality join when they are needed.
- The plan card fills in as you answer.
- The chat can talk and fill in the card. It cannot start, stop or approve anything. "Build it" comes in the next item and stays your tap.
- At first the personas do not read your project's code, and they say so when it matters. The project's earlier plans and its summary come in the second slice.
- **What it needs from you:** one model key for the chat. ADR 0116 picked Claude Sonnet 5.5, and Anthropic refused both of Foreman's keys on 2026-12-07. A new Anthropic key makes it work. Until there is one, the chat can run on a DeepInfra model by changing one setting.

## Context

ADR 0125 set what the chat is. ADR 0126 built the service that signs Didi in and shows the real work, and left stored chats to this item, because their shape depends on how a chat runs.

Foreman's agents run as Windmill flows that start a Kubernetes Job for each question. That suits work of ten minutes. A chat answer should start within seconds, so it cannot wait for a pod.

## Decision

1. **The app's service runs the chat itself (D-591).** `app-server` stores Didi's message, answers the browser, then calls the model and stores each reply.
   - Every conversation is worked one step at a time, and different conversations at the same time.
   - The service holds no unfinished work in memory only. A conversation whose last message still needs an answer is picked up again when the service starts.
   - A failed call leaves a plain line in the conversation, "I could not reach the model", with a way to try again. It never retries without end.
2. **A model call can only fill in one fixed form (D-592).** Every call ends in one tool call with a schema, and plain code decides what happens with it.
   - In the main chat the form holds a text, up to four choices, cards to show and, for an idea, the project, the title and a one-line reason for the thread to open.
   - In a thread it holds a text, up to four choices with the recommended one, what was settled, the plan as it stands, and the persona to bring in with a reason.
   - Code checks the project, the work and the persona it names. A name that does not exist is refused, and the model hears why once.
   - One question waits at a time (D-401). A persona brought in speaks once, then Product goes on.
   - A plan can only be marked as ready after the Developer has spoken, and the Designer too when the plan changes the UI (D-573). Code holds that, not the instructions.
   - At most eight model calls follow one message from Didi. This stops a loop, not a costly chat (D-011).
3. **Four tables, written only by the app's own role (D-593).** `factory_app` keeps its few rights on Foreman's records: it can still change none of them. A message, a plan version and a call are only ever added, never changed.
4. **New messages arrive through a waiting request (D-594).** `GET /api/app/workspace?wait=1` with the last tag is held for up to 25 seconds and answers as soon as something changed. It gives the speed of a stream with the read the app already has, in the browser and in the Android app. This settles the stream ADR 0126 left open.
5. **The model is a setting, and its key stays outside the service (D-595).** The task type `chat` joins the routing policy of ADR 0114, so its model must be in the catalog with a price and an approved provider.
   - It starts as Claude Sonnet 5.5 at Standard (D-400). Flex is not used, since Didi is waiting.
   - An egress proxy of the chat's own (`chat-proxy`) adds the key to each call, as for the agents' runs. The service never holds it, and a missing key stops the chat but not the sign-in, which has its own proxy.
   - The chat has its own key at `platform/app-server/models/<provider>`, so its spending can have its own limit at the provider.
6. **What the chat reads grows in slices (D-596).** Didi's words are the only instructions. Everything else is framed as data.
   - First slice: the conversation, the plan card and, in the main chat, the short status list of ADR 0125: each piece of work's project, title, stage, whether it needs Didi and its cost.
   - Second slice, in threads only: the project's accepted plans, the plans Didi sent back with their words, and a summary of the project's code (D-602). The project's other work comes with what was settled there (D-603).
     - The app's role still reads no decision and no evidence. It gets two views that hold only plans.
     - The summary is the repo map brief of D-251, which names folders, files and what they export. The runner keeps the newest one each time Triage reads the map, with its commit. A project has none until its first Triage, and the thread then says so.
     - These records change seldom, so they come before the conversation with a cache breakpoint of their own.
   - The notes file of D-404 is not built. It was meant to carry over what was set aside or already answered from one chat to the next. A thread now keeps each settled point as a record, and every other thread of the project reads those directly. So no model has to write a file, and nothing in it has to be checked for secrets or deleted. If threads turn out to miss something, the file can still come.
   - Later: reading the code when a question needs it, in a Job of its own as ADR 0116 says.
   - Until a slice is there, the instructions tell the personas what they cannot see, so they say so and do not guess.

## Tables

| Table                   | Holds                                                                                                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `factory.chats`         | One row for the main chat and one for each thread: its project, its title, when it started, and the idea it became (later) |
| `factory.chat_messages` | Each message in order: who wrote it, its text, its choices or cards, or that a persona joined and why                      |
| `factory.chat_plans`    | Each version of a thread's plan card, with a hash of its content for "Build it"                                            |
| `factory.chat_calls`    | Each model call: persona, model, tier, tokens and cost. No text                                                            |

A thread's id is also its piece of work's id in the app, before and after it is built, so a card never changes its address.

## Routes

| Route                      | What it does                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET /workspace`           | Gains `conversations`, `settled` and the plan of each thread. With `?wait=1` it waits for a change            |
| `POST /messages`           | Stores one message from Didi in a conversation. It carries an id made by the app, so a retry stores it once   |
| `POST /messages/try-again` | Asks for an answer again after a failed one                                                                   |
| `GET /messages`            | Older messages of one conversation, page by page. The workspace holds the newest 60 of each open conversation |

## Calls and caching

All personas of a thread share one prompt that does not change: the shared base, the four personas, the chat's own instructions and the tool. The conversation follows, then one last line that says who speaks now. So each call reads almost everything from the cache (D-483).

The cache lasts five minutes in the first slice. ADR 0116 picked an hour for a prompt with the project's plans and code in it. That prompt comes with the second slice, and so does the longer cache.

The main chat has no end, so it sends its newest 40 messages. A thread sends all of its messages. The automatic summary of D-405 starts past 150,000 tokens. Few threads get there, so it is not in the first slice: a thread that reaches the limit says so and offers to go on in a new one.

## Constraints

- No model call can change Foreman's records, a setting or an approval.
- `src/core/` holds the rules (what a form may do, who speaks next, when a plan is ready), with no HTTP, database or clock (D-162).
- A message is at most 8,000 characters. The logs hold no message text.
- The four tables and the chat's provider get entries in the data map in the pull request that first stores a message. A chat holds Didi's own words. The app asks for no other personal data.
- The migration, the key and the wider proxy list are privileged, and Didi approves them.

## How it is tested

- The rules by unit tests on plain values: who speaks next, what is refused, when a plan is ready, what the app sees.
- The tables and the role's rights against a real Postgres, including that a stored message cannot be changed.
- The service with a stand-in for the model: a message is stored when the model is down, two threads move at once, a restart picks up an unanswered message, a retry is stored once, and a waiting request ends on a new message.
- The instructions by hand, on a real model, before the pull request that switches the chat on.

## How success is judged

- Didi sends two ideas in a row from a phone, and both threads move without waiting for each other.
- The first answer shows within ten seconds on a normal day.
- With no model, the message is kept, the app says what is wrong, and trying again works.
- The sum of a thread's calls is the cost its card shows, and it counts in Insights.

## Order of the work

- **4a.** The tables, the rules, the service's side and the app's read. Then the key's place in the cluster, which switches the chat on.
- **4b.** The planning reads, the project's summary and what other threads settled.
- **4c.** Reading the code.

Item 5 of ADR 0125, "Build it", follows 4a and does not wait for 4b or 4c.

## What changes for earlier decisions

| Decision         | What happens to it                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------- |
| ADR 0126, tables | Kept. The role gets four more tables of its own and no new right on Foreman's records         |
| D-583            | One read stays. It can wait for a change, in place of a stream                                |
| D-400            | Kept as the start. The model is a setting, so another one is a change of one row, not of code |
| D-403, D-405     | Kept. D-403's usual reads and summary are slice 4b, and reading the code is 4c                |
| D-404            | Not built. What other threads settled takes its place (D-603), unless Didi wants the file     |

## Open points

- How long chats are kept. Proposed: until Didi removes the project (D-411).
- Whether Didi can delete a single thread. Proposed: later, with the notes file.
- How a failed key reaches Didi when the app is closed (N-125).

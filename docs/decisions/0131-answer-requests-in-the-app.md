# 0131. Answer open requests in the app

- **Status:** proposed on 2026-12-28 (D-610 to D-613). Didi asked for it; merging its pull request accepts how it is done.
- **Date:** 2026-12-28
- **Related:** D-117, D-149, D-201, D-230, D-254, D-278, D-501, D-580, D-597, D-598, D-599, D-601, [ADR 0125](./0125-chat-first-app.md), [ADR 0126](./0126-app-server.md), [ADR 0129](./0129-build-it-and-settings.md)

## Summary for Didi

- A request's card in the app shows what you need to decide: the question, the plan or the team's note, and a link to the work. You tap Approve, Request changes or Reject there, with your words when they are needed.
- The answer does the same as the Windmill form does today, with the same rules. Work goes on within about half a minute.
- Answers that spend money, give access, delete data or release to production stay on Windmill for now. They come next, with your fingerprint at the tap.
- **What it needs from you:** nothing new. It uses the Windmill token of "Build it".

## Context

The app shows Didi's open requests and links each to the Answer a request form on Windmill (D-501). There Didi has to find the request again in a list, without the plan or the note it is about. Windmill will also move to a server of our own, so a link to its pages is not a place to build on.

Didi, 2026-12-28: "i'd like to answer windmill requests from foreman (because soon we will self host windmill)".

ADR 0129 already carries one of Didi's approvals from the app: the tap on "Build it" is a row, a Windmill flow takes it, and the reconcile pass is the safety net. ADR 0129 left design picks and other requests open.

## Decision

1. **An answer is a row, and the runner acts on it (D-610).** `POST /requests/answer` names the request, the choice, the options and Didi's words. The service checks the answer against the open request with the approval page's own rules (`approvalAnswerProblem`, D-254) and adds one row to the new table `factory.app_answers`. A request takes at most one, so a second tap changes nothing.
   - The runner checks it again and records it through `recordAnswer`, as the approval page and the form do. Everything that follows an answer is the same code. The decision says that it came from the app.
   - An answer is recorded also while Foreman is paused (D-201). What follows it waits.
   - Until the runner has taken it, the app shows the request as answered. It no longer counts as something that needs Didi.
   - Rejected: letting the service write decisions itself, as in ADR 0129.
2. **Gates with outside consequences stay on Windmill (D-611).** The app answers these kinds: `scope` (plans, releases of held work, cancels), `escalation`, `council_question`, `visual_approval` and `privileged_path`. It refuses `new_credentials`, `drop_data`, `dns`, `pii_access`, `spend`, `send_message`, `production_deploy` and `playbook_rule`, and keeps the link to Windmill for them.
   - The reason is D-599: no passkey is asked at the tap, and that rested on the app being unable to release to production.
   - `privileged_path` is in. Approve merges the pull request into that project's main branch, as a merge in GitHub's own app on the same phone does.
   - Today Foreman opens only one kind from the second list: the `new_credentials` request to trust a documentation site.
3. **The same flow and the same token (D-612).** The service starts `f/foreman/build_from_chat`, which now takes the waiting answers first and then the taps on "Build it". The flow takes no input, so the token still can do nothing but say "look".
   - Its name says less than it does. A new name needs a new token from Didi, so it waits for a moment when the token changes anyway.
4. **The app shows what a request is about (D-613).** The workspace answer carries, for each request, a short list of its recorded texts picked by name (a plan, its reason, the Council's note, the protected files), and one link to GitHub. The role could already read this record (ADR 0126), and nothing new is granted.

## Constraints

- No model can answer a request. The chat's personas keep saying where Didi does it.
- The route needs the session and the app's own origin, as every other one.
- Didi's words are kept as typed, and no log holds them.
- The rules exist once, in `src/core/approvals.ts`. The app may show them early and never decides them.

## Order of the work

1. The table, the route, the runner's side and what the app is sent (this pull request). The app keeps its link until it is updated.
2. The answer card in foreman-app.
3. The remaining kinds, with a passkey at the tap.
4. A design request that shows its screenshots in the app. Until then it links to them on GitHub.

## How success is judged

- An answer from the app leaves the same decision and the same moves as the same answer from the form, apart from `via`.
- Two taps, a repeated flow and the reconcile pass together record one answer.
- An answer to a request that was closed or replaced in the meantime records nothing, and the app says so.
- The app's role still can change nothing in Foreman's own records, checked against a real database.

## What changes for earlier decisions

| Decision        | What happens to it                                                        |
| --------------- | ------------------------------------------------------------------------- |
| D-501           | The form stays, for the kinds the app does not answer and as the way back |
| D-580, ADR 0126 | The role gets one more table to add to. It still changes nothing          |
| D-598           | The flow takes answers too. Path, token and "no input" stay               |
| D-599           | Kept for the kinds of item 2. The others wait for a passkey at the tap    |

## Open points

- The size call on a design approval (D-278) is not asked in the app. Nothing reads it today (N-130).
- An answer that the runner fails to take again and again shows only in the reconcile pass's result, and in the daily check as a request that still waits.

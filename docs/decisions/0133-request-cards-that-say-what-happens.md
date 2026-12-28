# 0133. Say on a request's card what is asked and what each button does

- **Status:** proposed on 2026-12-28 (D-618 to D-620). Didi approved the design; merging its pull requests accepts how it is done.
- **Date:** 2026-12-28
- **Related:** D-301, D-308, D-412, D-414, D-463, D-549, D-610, D-611, [ADR 0131](./0131-answer-requests-in-the-app.md)

## Summary for Didi

- A request's card shows one question, one line on why it waits for you, what the team suggests, and buttons that say what happens. The team's long text folds away.
- "Stop this work" really stops it. Before, every answer to stuck work sent it back to a builder, "Reject" too.
- You read "the team" where Foreman's records say "the Council", with an icon of its own.
- **What it needs from you:** nothing new.

## Context

The app shows a request's recorded text and the approval form's three answers, Approve, Request changes and Reject, for every request (ADR 0131). Didi, 2026-12-28, on the first one: "it is not clear why it is waiting for me/what i am meant to resolve/what happens if i click approve". And: "can we also replace the term "the council" with "the team"".

The three answers do not mean the same for every request. For stuck work all three do the same: the item goes back to a builder with Didi's words. For a plan, Reject and Request changes do the same. For held work, a Reject leaves it held and nothing asks again.

## Decision

1. **The card's text and buttons belong to the subject of the request (D-618).** `src/core/app-request-card.ts` has one entry for each topic the runner opens: a question, a line on why Didi is asked, and buttons with their effect. A button is there only when the runner does what it says. Each button names the answer the app sends back, so the rules of `approvalAnswerProblem` stay the only ones.
   - The service sends the card. A new subject needs no new app.
   - The records keep the word Council. Didi reads "the team": what the app shows is reworded as it is read, so requests that are stored already change too. Code, contracts and the bots' own input keep the name.
2. **`stop` is a fourth answer, and it is Didi's cancel (D-619).** The runner cancels the item the request is about and every item that waits for it, those first, so none of them starts in between. For an idea it cancels all of its items, or withdraws its plan when it has none. It uses the code of the cancel form (`cancelByDidi`, D-308, D-412), closes the pull requests as that form does, and closes the request.
   - It cannot be undone, and the card says so. Only a second tap sends it.
   - An item with a run in progress is cancelled when the run ends. While Foreman is paused, or in dry run, nothing is recorded and the answer waits.
   - Rejected: reading Reject as a stop. The form on Windmill and apps from before this card send Reject with its old meaning, and a stop is final.
3. **The team writes its question for Didi, and asks itself first (D-620).** The Council's answer on an escalation gets fields for Didi: the question, why it needs Didi, and what the team suggests. What only lacks information (a file, a log, a test's output) goes back to the team, up to the existing limit of two returns (D-414).

## Constraints

- No model's text decides which buttons there are or what they do.
- What the records add to the card is data. It is cut to one line or folds away.
- Didi's words are kept as typed. When Didi adds none, the button's own label is recorded where an answer needs words.
- An app from before this card keeps working: the service still sends the older fields.

## Order of the work

1. The card, the stop and the words (this pull request).
2. The card in foreman-app, with the team's icon.
3. The team's own question and suggestion, and missing information (D-620).
4. "The team" in the daily report and on Windmill's forms.

## How success is judged

- For every subject, each button is an answer the runner takes, checked in one test over all subjects.
- After "Stop this work", nothing of it starts again and no request about it is open.
- Didi can answer a request without opening the folded text.

## What changes for earlier decisions

| Decision     | What happens to it                                                         |
| ------------ | -------------------------------------------------------------------------- |
| D-549        | Kept. The app's stop is Didi's own tap, not a session's                    |
| D-610, D-611 | Kept. The table takes one more answer, and the same kinds stay on Windmill |

## Open points

- The app is getting a way to close a whole plan that can be undone. When that exists, "Stop this work" may use it instead.

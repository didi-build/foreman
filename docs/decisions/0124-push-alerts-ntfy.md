# 0124. Push alerts to Didi's phone through ntfy

- **Status:** accepted on 2026-12-16 (D-569). Didi chose push alerts with a link over the page-only daily check ("Push alert with a link") and ntfy as the push service ("ntfy"), both on 2026-12-16. Slice 1 (blocking questions) is built with this ADR; slice 2 (stalls over an hour) is its own pull request.
- **Date:** 2026-12-16
- **Related:** D-112, D-296, D-302, D-319, D-320, D-501, D-569, N-135, build plan M4.3, [ADR 0111](./0111-kubernetes-ready-conventions.md) section 4

## Summary for Didi

**What you get**

- When Foreman opens a question that blocks work and waits for you (an escalation, a plan or scope approval, a gate), your phone gets one ntfy alert within one reconcile pass. Tapping it opens the Answer a request form in Windmill.
- The alert says how many new questions there are, how many wait in all, and each new one's kind and request id, which is what the form asks for. It never carries an item's title, a question's text, your words or a secret.
- Each question alerts once. A send that fails is tried again on the next pass and shows in the reconcile result's problems. Alerts never hold work up.

**What you do once**

1. Install the ntfy app on your phone.
2. Make a topic name of 32 to 64 random letters and digits (for example `openssl rand -hex 20`). Subscribe to it on `ntfy.sh` in the app.
3. Store it in Windmill as a secret variable at `f/foreman/platform/notify/ntfy-topic`. This is a new secret, so it is your approve-once step.

Until the topic is stored, each pass reports "the push alert was not sent: the ntfy topic could not be read" and marks nothing, so every question still open then alerts once the topic is there.

**What is not in it yet**

- Slice 2: an alert for stalled work past an hour (D-112), from the stall check the daily check already uses (N-135).
- A self-hosted ntfy server (with access tokens) instead of the public one. Possible later with the cluster, by changing the server address.

## Context

Didi reads Foreman's questions on the daily check page (D-319), a Windmill run result they open now and then. On 2026-12-15 an escalation of the chat v1 design item waited 29 hours unseen and held up 3 items, and two other blocking questions had waited 5 and 6 days. D-319 chose page-only delivery until a proper frontend exists, and M4.3 ("push alerts for blocking gates and long stalls") had no provider. The `gate_requests.last_notified_at` column has existed since migration 0001 for this purpose and was never written.

## Decision

1. **Provider.** ntfy (https://ntfy.sh, docs at https://docs.ntfy.sh/publish/), on its public server, behind a `Notifier` port (`src/core/alerts.ts`) with one adapter (`src/adapters/notify/ntfy.ts`). One HTTP POST to `https://ntfy.sh/<topic>`: the body is the message; `Title`, `Priority`, `Tags` and `Click` headers carry the rest. No account and no cost.
2. **The topic is a secret.** On the public server, anyone who knows a topic can read it, so the topic is a long random name kept as a secret at `platform/notify/ntfy-topic` (Windmill now, Vault later, ADR 0111 section 4), read on each send, checked to be 32 to 64 of `[A-Za-z0-9_-]`, and never logged, returned or put in an error.
3. **What triggers an alert (slice 1).** Every open gate request with owner `didi` and `blocking` true whose `last_notified_at` is null. The reconcile flow's live passes take one alert step last, so it sees every question the pass opened. One alert per pass lists the new ones (at most 5 by kind and id, the rest counted), then marks each with `last_notified_at` (`Store.markGateRequestNotified`, set once). A send that throws marks nothing and is reported in `problems`; the next pass sends again. In dry run and under the kill switch the step does not run.
4. **What an alert carries.** A fixed title, the count of new and open questions, each new request's kind and id, and the link. No item title, question text, Didi's words or secret, since the push service is outside Foreman.
5. **The link.** The Answer a request form's page in Windmill, built from the job's `BASE_URL` and `WM_WORKSPACE` (`windmillFlowPage` in `flows/lib/windmill.ts`): `<BASE_URL>/flows/get/f/foreman/answer_request?workspace=<id>`. Only an `https:` address; otherwise the alert goes without a link. The page is behind Windmill's sign-in.

## Constraints

- Alerts never block progress (M4.3): no pass waits on a send, and a failed send changes nothing.
- Plumbing only: no model is used (essential: plumbing never depends on model usage).
- Nothing personal or secret leaves Foreman in an alert. Request ids are opaque.
- The core stays deterministic: the clock and the notifier are passed in (D-162).
- No migration: the column exists.

## How success is judged

- Unit (`test/alerts.test.ts`): only blocking requests owned by Didi alert; each alerts once; a failed send marks nothing and the next pass sends; the message lists kinds and ids, counts the rest and carries no question text.
- Unit (`src/adapters/notify/ntfy.test.ts`): the POST's address, body and headers; no `Click` without a link; a bad topic refused before any request; every refusal names only the step and status, never the topic.
- Flow (`test/flows/alert-flows.test.ts`): the reconcile flow alerts once for a new question with the form's link, reports a failed send and sends it next pass, and sends nothing in dry run or under the kill switch.
- In use: after the topic is stored, the next pass alerts for every blocking question then open, and later questions arrive within one reconcile interval.

## Reasons

- ntfy needs no account and no money, and its publish call is one plain HTTP request, so the adapter is small and needs no SDK. Didi chose it over a Telegram bot (more setup) and email (easy to miss, needs a sender account).
- Marking after the send gives at-least-once delivery: a pass cut short between the send and the mark alerts twice, which is better than never.
- One alert per pass rather than one per question keeps a burst (a plan with several gates) to one buzz.

## Consequences

- D-319's "no alert" part is replaced; the daily check page stays as it is (D-320).
- The reconcile flow reads one more secret, only when there is something to send.
- Slice 2 (stalls) can reuse the port and the step, with its own once-only mark (N-135).

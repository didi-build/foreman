# 0126. Give the app a small server of its own, reading only at first

- **Status:** accepted on 2026-12-22 with option A (D-580 to D-584). Didi approved merging the pull request that added it. Its parts are built slice by slice, as listed under Order of the work.
- **Date:** 2026-12-22
- **Related:** D-007, D-011, D-117, D-273, D-319, D-328, D-343, D-345, D-353, D-393, D-394, D-395, D-411, D-501, N-96, [ADR 0102](./0102-state-api-hosting-and-agent-auth.md), [ADR 0113](./0113-github-evidence-ingestion.md), [ADR 0115](./0115-foreman-app.md), [ADR 0118](./0118-one-approval-projects.md), [ADR 0125](./0125-chat-first-app.md)

## Summary for Didi

This is the design note ADR 0125 asks for before item 3 of its order of work.

**What you get at the end of it**

- You open `foreman.didi.build` on your phone, sign in with Google, and see your real projects: what needs you, what is running and how far each piece is.
- Then the costs, the daily report and the developer log, also real.
- Then passkeys, so your phone signs in with your fingerprint or face.

Typing in the chat is not in this step. Until live planning is built (the next one), the chat says so instead of pretending.

**One choice (recommended first): how a change to the app goes live**

- A (recommended): the app you try at `foreman-app.didi.build` and the real one are the same copy. When you merge a change, it is live in both. No release step to build or wait for. A bad merge shows up in the real app until it is undone.
- B: the real app changes only when you approve a release. Safer, but the release step has to be designed and built first.

A rests on you being the one who merges. Before Foreman's own agents merge changes to the app again, this must be decided again.

**What only you can do, in this order**

1. Merge this.
2. Create the Google sign-in client (about ten minutes, with steps written out for you) and store its two values.
3. Review the pull request that adds the tables, approve the database run, then create the service's database login in Supabase, as you did for the other two services.
4. Approve the two infrastructure runs that start the service and open its address.

## Context

ADR 0115 decided that a small service in Foreman's cluster handles sign-in and the app's data, and left its name, its routes and the sharing of the address open. ADR 0125 decided what the app shows. The app's screens exist on sample data in `foreman-app` (pull request 26, open), behind one module that expects everything as one `Workspace` value.

Facts that shape the design:

- The state API is built for agents and forms. Each call carries a token for one run or one project, and none of its routes lists everything for one person.
- The GitHub receiver already has its own database role, `factory_ingest`, with only the rights it needs (ADR 0113).
- Open requests are answered today with the Answer a request form in Windmill (D-501).
- The daily check keeps no record of itself. Past checks exist only as results of Windmill runs.
- Nothing in the store holds a chat yet.

## Decision

1. **A new service, `app-server`, with its own database role (D-580).** It lives in `src/app-server/`, made from the sample service, with its own image. It reads Postgres directly as a new role, `factory_app`. The role can select named columns of a fixed list of tables and can write only the app's own tables. This changes ADR 0115 decision 5, where the service was to go through the state API. Reasons:
   - The state API would need a new kind of caller that sees every project, next to tokens made to see only one.
   - The database itself then refuses any other read or write, whatever a bug in the service asks for.
   - Later writes to Foreman's records, such as "Build it", still go through the runner and never through this role.
2. **Google sign-in first, passkeys as their own slice (D-581).** Sign-in uses Google's OpenID Connect code flow with PKCE, and asks only for the `openid` scope, so Foreman receives no name and no email.
   - Google's `sub` value identifies the account. Google documents it as unique and never reused. The one allowed value is stored with the secrets and never in the repository.
   - The service checks the ID token's signature, issuer, audience, expiry and nonce.
   - Any other account is refused. The refusal shows that person their own account id and nothing else, which is also how Didi finds the value to store the first time.
   - The state, the nonce and the PKCE verifier sit in a cookie that lasts ten minutes, so someone who is not signed in cannot make the service write to the database.
3. **A session is a random token, stored only as a hash (D-582).** As with run tokens, the database holds the SHA-256 hash, so no session signing key is needed, which ADR 0115 had planned for.
   - The cookie is `__Host-foreman`, `HttpOnly`, `Secure`, `SameSite=Lax`.
   - A session ends after 30 days without use, and after 90 days in any case.
   - Signing out ends it in the database at once.
   - Every request that changes something must carry Foreman's own `Origin`.
4. **One read for the whole app (D-583).** `GET /api/app/workspace` returns the app's `Workspace` value. The app asks every 5 seconds while it is on screen and stops when it is not. An unchanged answer is an empty 304. A stream arrives with live chat, where 5 seconds would feel slow.
   - One pure function in `src/core/` turns the stored records into that value.
   - Every field is picked by name, so a new column never shows by accident.
   - Every read is limited, so the answer does not grow with Foreman's history.
5. **One address for the app and its server (D-584, choice A).** This settles how N-96 option (a) is done:
   - `foreman.didi.build/*` goes to the Worker of `foreman-app`, the same one that serves `foreman-app.didi.build`.
   - `foreman.didi.build/api/*` is a route with no Worker. Cloudflare picks the most specific route, so these requests pass by the Worker and reach the tunnel as today.
   - The tunnel gets one more rule, for the exact `/api/app/` paths below. The webhook and planning rules do not change, and any other path still gets a 404.
   - The app uses the real server only on `foreman.didi.build`. Anywhere else it shows sample data and says so. The session cookie never reaches the other address.

## Routes

All under `https://foreman.didi.build/api/app`. Every answer is `Cache-Control: no-store`, apart from the 304 check, which only this browser uses.

| Route                           | Signed in | What it does                                                                   | Slice |
| ------------------------------- | --------- | ------------------------------------------------------------------------------ | ----- |
| `GET /session`                  | No        | Says whether this browser is signed in                                         | 3a    |
| `GET /sign-in/google`           | No        | Sends the browser to Google                                                    | 3a    |
| `GET /sign-in/google/callback`  | No        | Checks Google's answer, starts the session, returns to the app                 | 3a    |
| `GET /sign-in/android`          | No        | The same for the Android app, whose secret's hash it carries (D-589, ADR 0127) | 3a    |
| `POST /sign-in/android/session` | No        | Trades the one-time code and the app's secret for a session (D-589)            | 3a    |
| `POST /sign-out`                | Yes       | Ends this session                                                              | 3a    |
| `GET /workspace`                | Yes       | Everything the app shows. Costs, reports and the log join in 3b                | 3a    |
| `POST /sign-in/passkey/options` | No        | What the device needs to sign in with a passkey                                | 3c    |
| `POST /sign-in/passkey`         | No        | Checks the passkey and starts the session                                      | 3c    |
| `GET /passkeys`                 | Yes       | The registered devices                                                         | 3c    |
| `POST /passkeys/options`        | Yes       | What the device needs to register a passkey                                    | 3c    |
| `POST /passkeys`                | Yes       | Checks and stores a new passkey                                                | 3c    |
| `POST /passkeys/remove`         | Yes       | Removes a passkey and signs its device out                                     | 3c    |

`/health` stays inside the cluster. Sign-in routes have a small fixed request limit.

## Tables

| Table                    | Holds                                                                        | Written by            | Slice |
| ------------------------ | ---------------------------------------------------------------------------- | --------------------- | ----- |
| `factory.app_sessions`   | The token's hash, how it was signed in, start, last use, expiry and end time | `factory_app`         | 3a    |
| `factory.daily_checks`   | One row for each daily check: when it was made and its counts. Append-only   | The runner            | 3b    |
| `factory.app_passkeys`   | The credential id, public key, counter, a name for the device, last use      | `factory_app`         | 3c    |
| Chats, threads, messages | Not here. They are designed with live planning, which is what writes them    | Decided in that slice | Later |

ADR 0125 listed stored chats and threads under this item. They move to the next one, because their shape depends on how a chat runs, and nothing would write them before then.

What `factory_app` may read in 3a: `projects`, `nodes`, `edges`, `transitions`, `gate_requests`, `runs` and `settings`. In 3b, also `daily_checks`, `github_deliveries` and `scans` (not what a scan found, which carries titles). It has no right to `gate_requests.approval_url`, to `run_tokens`, or to `decisions` and `evidence`, whose text can quote Didi or a run's input.

## How the records become what the app shows

| In the app                | From the store                                                                                                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A piece of work           | An idea. Rejected and parked ideas are left out                                                                                                                               |
| Its stage                 | Planning until the plan is accepted, building until every item is done or cancelled, then done                                                                                |
| Its steps                 | The items the idea was split into, in the order they block each other. Cancelled items are left out                                                                           |
| Tasks inside a step       | The states of the item's track, in plain words. Ticked only when the runner recorded the move                                                                                 |
| Who is working            | The persona of the step's owner: Triage and the Council show as Product, QA as Quality                                                                                        |
| Needs me                  | Open requests owned by Didi. One piece of work can have several, so the app's single `need` becomes a list. Each links to the Answer a request form and shows the id to paste |
| Costs                     | `runs.cost_usd`, by the Toronto day the run ended, project and persona, for the last seven days                                                                               |
| Daily report              | The newest daily check of each day                                                                                                                                            |
| Developer log             | The latest runs, moves, GitHub deliveries and scans, newest first                                                                                                             |
| What was settled, reasons | Empty for now, and hidden. They come with live planning and step notes                                                                                                        |

A record that fits none of these is left out of the screen and logged by the service, so one odd item cannot blank the whole app.

Settings are shown and cannot be changed yet. The message box, "Build it" and design picks are off on real data, each with a line saying what to use today.

## Order of the work

Each slice is something Didi can open and try.

- **3a. Sign in and see real work.** In `foreman`: the migration, the service, its image and its place in the cluster, the tunnel rule and the two routes. In `foreman-app`: the real client and the sign-in screen.
- **3b. Costs, daily report and developer log.** The daily check flow starts saving its result. Days before that are not filled in. Only its counts and its cost are saved, because the check itself quotes titles, questions and Didi's words, which the app's role may not read. The log shows the newest 40 of each kind, so a burst of one kind does not hide the others.
- **3c. Passkeys.** As built (2026-12-22):
  - A passkey can be registered only within ten minutes of a Google sign-in, so someone holding an old session cannot add one that outlives it.
  - Every use asks for Didi's fingerprint, face or screen lock.
  - Removing a passkey also ends every session of that device, the one it was registered in included.
  - The checks are done by `@simplewebauthn/server`, pinned. Writing them by hand would be the riskier choice.
  - The Android app's passkeys are accepted once `app.androidCertificate` in the platform settings holds the fingerprint of the app's signing certificate. The fingerprint is public.

3a is several pull requests. The order is: the service with its migration, so the role's rights are tested against the code that uses them; the cluster; the address; the app. Until the address is open, the service is tested against a local Postgres and a stand-in for Google.

## Constraints

- In this item the service changes nothing in Foreman's records. The database role enforces it.
- Only Didi's Google account signs in.
- The service calls only Google's token and key addresses, through its own egress proxy with its own list. It shares neither the Windmill proxy's list nor its rights (D-328).
- The browser never receives a secret, a token other than its own session, or an approval link.
- The service never logs a cookie, a code, a token or the account id.
- The migration, the infrastructure changes and the new credentials (the Google client, the allowed account id and the role's database login) are privileged. Didi approves each.
- Didi's Google account id, the sessions and the passkeys get entries in the data map in the same pull request that first stores them.
- `src/core/` stays free of HTTP, the database and the clock.

## How success is judged

- Didi signs in from a phone and sees the same open requests as in that morning's daily check, apart from those opened or answered since.
- Another Google account is refused, and a request with no session gets no data. Both are tested.
- A test connects as `factory_app` and shows that it cannot change an item, answer a request, or read an approval link or a run token.
- A recorded move shows on an open screen within 10 seconds.
- A session that was signed out stops working at once, even with a copied cookie.
- After the address change, `/api/github/webhook` still receives GitHub's deliveries and `/` shows the app.
- The week's cost in the app equals the sum of the recorded runs.

**What is tested where:** the mapping by unit tests on plain records; the role's rights by tests against a real Postgres; sign-in by the service's own tests against a stand-in for Google; the whole path once by hand, on Didi's phone.

## Consequences

- One more pod and one more proxy pod run in the cluster, at the same small size as the others.
- A second service reads the store directly, so a schema change must keep the app's reads working. The tests against Postgres catch that.
- With choice A, `foreman-app` has no separate production. Undoing a bad merge is another merge.
- Someone holding Didi's unlocked phone can read the app. They cannot approve anything there until "Build it" exists, which is when asking for the passkey again must be settled.

## What changes for earlier decisions

| Decision             | What happens to it                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| ADR 0115 decision 5  | The service reads the database with its own role, not through the state API. The rest stays    |
| ADR 0115 constraints | No session signing key, since sessions are stored as hashes                                    |
| ADR 0115 open points | Settled: the name, the routes, the shared address, and (with choice A) how the app goes live   |
| ADR 0125 order, 3    | Stored chats and threads move from item 3 to item 4                                            |
| D-393                | Kept. Google comes first and passkeys follow                                                   |
| D-395, N-96          | Kept. The routing is option (a) of N-96                                                        |
| D-319                | The daily check stays as it is. It also saves its result, so its flow no longer writes nothing |

## Open points

- Whether "Build it" asks for the passkey again after a long idle time. Settled with that slice.
- How long daily checks are kept. Proposed: with the rest of Foreman's records (D-169).
- Whether Foreman's own agents may merge app changes under choice A, before they work on the app again.

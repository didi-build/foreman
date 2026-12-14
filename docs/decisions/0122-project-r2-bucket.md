# 0122. An R2 bucket for projects that ask for one

- **Status:** accepted on 2026-12-14, when the pull request that added it merged (PR 334). Proposed on 2026-12-14 (D-563). Didi chose to build it and chose opt-in on 2026-12-14. Each slice of the build plan is its own pull request. Slice 2, setup and deploy, is built (O-185). Slice 3, the opt-in, is built (O-186).
- **Date:** 2026-12-14
- **Related:** D-165, D-174, D-435, D-439, D-440, D-445, D-447, O-160, O-161, O-165, [ADR 0118](./0118-one-approval-projects.md) appendices C, D, F and G

## Summary for Didi

**What you get**

- The New project form gets one more box: "Object storage (R2 bucket)". It is unticked by default.
- When it is ticked, the form makes an R2 bucket `<slug>-staging` next to the project's D1 database, and the project's Worker can use it as `env.BUCKET`.
- Every staging deploy of that project binds the bucket again, so it never drops off.
- Projects that do not tick the box are exactly as today.

**What you do**

- Create one new Cloudflare token with **Workers R2 Storage: Edit** only, and store it in Windmill, the way you stored the D1 token (D-445). Slice 2 tells you when.

**What is not in it yet**

- Turning storage on for a project that already exists (N-131). New projects only, for now.
- A bucket on the cluster target. Cloudflare is a stepping stone (D-174); a project that uses `env.BUCKET` will need DigitalOcean Spaces or similar when it moves (N-132). Didi accepted this on 2026-12-14: "I want the CloudFlare parts to work in the meantime while I build other side apps".

## Context

Foreman sets up a Cloudflare project with one binding of its own, the D1 database `DB` (ADR 0118 appendix F, O-160), plus the product secrets (D-440). There is no way to give a project file storage. Didi wants it for side apps built while Foreman's own work continues. An R2 bucket is Cloudflare's object storage and binds to a Worker the same way D1 does.

Didi chose opt-in (2026-12-14) over a bucket for every project. Most projects do not need file storage, and each extra resource is one more thing to look after.

## Decision

1. **Opt-in, recorded in two places.** The project file in `didi-build/foreman-projects` gains `objectStorage: true | false`. The store's project row gains `object_storage boolean not null default false` (a new migration). A project file without the field reads as `false`, so every existing file stays valid with no edit. The New project form writes the field on every new file.
2. **One bucket, `<slug>-staging`.** Same name as the D1 database and the staging Worker. The slug rule (at most 47 characters) keeps it inside R2's limit of 3 to 63 lowercase letters, digits and hyphens. Location hint `enam`, as for D1 (D-447). No jurisdiction.
3. **One binding name, `BUCKET`.** Fixed, like `DB`. It joins `RESERVED_BINDING_NAMES` (`src/core/deploy-target.ts`) for every project, so no product secret can take the name, whether or not storage is on.
4. **Bound by name, not inherited.** Unlike D1, an R2 binding names the bucket, not a secret id: `{"type": "r2_bucket", "name": "BUCKET", "bucket_name": "<slug>-staging"}`. So each upload for a project with storage sends it directly. Nothing has to be carried over, and nothing is kept that is not already known from the slug.
5. **Setup finds before it makes.** In `setUp`, after the database step and before the placeholder: if the request asks for storage, `GET /accounts/{a}/r2/buckets/<slug>-staging`; if not found, `POST /accounts/{a}/r2/buckets` with `{"name", "locationHint": "enam"}`. Answers `found`, `created` or `would_create`, like the database. A request without storage makes no R2 call.
6. **Deploys.** For a project row with `objectStorage`, every upload with a Worker module adds the binding from point 4. A build in the old layout (assets only) sends no binding, as today. If Cloudflare refuses the upload because the bucket is missing, the deploy is refused as an infrastructure refusal. Slice 2 keeps it the plain `cloudflare_refused` with Cloudflare's codes until a first real run shows which code means a missing bucket (O-185).
7. **A third allow-list and credential.** `R2_ALLOWED_CALLS` admits exactly the two bucket calls above, for names ending in `-staging`. They use a new R2 token, read by path like the D1 token. The staging deploy token is not widened: binding a bucket on upload needs only Workers Scripts Write.
8. **The template is a later slice.** Launchpad's `wrangler.jsonc` stays as it is. A project that ticks the box adds the `r2_buckets` entry for local runs itself, or a later Launchpad slice adds it behind `init-project`. Foreman never takes bindings from the build (ADR 0118 appendix G), so production behaviour does not depend on it.

## Constraints

- Cloudflare appears only in `src/adapters/deploy/`. The core sees a boolean and a step result, never an R2 type (AGENTS.md section 3).
- A new credential is approve-once: Didi creates the token (AGENTS.md section 5).
- The migration and the project file schema are privileged paths and wait for Didi's review.
- Every refusal is fixed text and names its call (`bucket_get`, `bucket_create`), the status and Cloudflare's numeric codes, never Cloudflare's message (O-139).
- **What the token can reach.** Cloudflare gives "Workers R2 Storage: Edit" per account, not per bucket, so the token can also read and delete Foreman's own OpenTofu state bucket (ADR 0110). The state is encrypted, so it cannot be read, but it could be deleted. Foreman's code only gets and creates buckets, and the allow-list refuses any other call or any name not ending in `-staging`. The state bucket's name does not end in `-staging`.

## How success is judged

- Unit tests in `cloudflare-staging.test.ts`, at the adapter seam with a fake HTTP: setup with storage finds, creates, or in a dry run would create the bucket, and the placeholder upload carries both `DB` and `BUCKET`; setup without storage makes no R2 call and uploads exactly today's metadata; a deploy for a project with storage sends the `r2_bucket` binding, and one without sends exactly today's; a refused or malformed R2 answer refuses with the right step and code; the allow-list refuses any other R2 path or name.
- Unit tests for `project-entry.ts`: a file with no `objectStorage` reads as `false`; a non-boolean value is refused.
- Unit tests for the New project form: the box reaches the file, the row and `setUp`; a re-run with the same values matches.
- `npm run check` passes.
- The first real project with the box ticked shows `env.BUCKET` working at `<slug>.didi.build/api` (a first-run check, like O-160's).

## Build plan

1. **This ADR** and the decision-log entries (D-563, N-131, N-132).
2. **Setup and deploy** (`foreman`): the adapter's bucket step, `R2_ALLOWED_CALLS`, the R2 credential, the binding on upload, `BUCKET` reserved, `ProjectSetUpRequest.objectStorage` and the `bucket` step result. Didi after: creates the R2 token and stores it in Windmill.
3. **Opt-in** (`foreman`): the `objectStorage` field in `project-entry.ts`, the migration and `Project.objectStorage`, and the New project form's box, passed to `setUp` and recorded.
4. **Template, optional** (`launchpad`): an `r2_buckets` entry for local runs when the project opts in.

Slices 2 and 3 can be built in either order. No project should tick the box until both have merged and the token exists.

## Reasons

- Opt-in was Didi's choice (2026-12-14).
- Binding by name keeps the deploy simple and lets a later "turn it on" (N-131) work on the next deploy with no carried-over state.
- A separate token keeps today's tokens exactly as wide as they are, as D-445 did for D1.

## Consequences

- Projects with storage depend on Cloudflare more than others, which matters when the move off Cloudflare comes (N-132).
- R2's free tier (10 GB-month of storage, read 2026-11-06 in `docs/costs.md`) covers early side apps. Use beyond it is billed on Cloudflare and shows in its dashboard.

## Sources

Read on 2026-12-14 through Cloudflare's documentation search: "Bindings" and "Workers API" for R2 (the `r2_buckets` binding with `binding` and `bucket_name`), "Data location" (jurisdictions, location hints), "Authentication" for R2 tokens (the "Workers R2 Storage Write" permission group, per account), and the API's "Create bucket" example (`POST /accounts/{account_id}/r2/buckets` with `{"name"}`). The exact Upload Worker metadata field names (`type: "r2_bucket"`, `bucket_name`) and the create body's `locationHint` are checked against the API reference in slice 2 before code relies on them.

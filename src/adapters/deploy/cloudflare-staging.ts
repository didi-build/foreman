// The deploy adapter's staging target on Cloudflare (ADR 0111 section 2, `deploy`; D-353, O-116),
// the `cloudflare` deploy target (ADR 0118 appendix G, O-159). It checks CI's build
// (./site-files.ts) and, only when the set passes, uploads exactly those files to the project's
// Worker `<slug>-staging` with Cloudflare's direct upload for Workers static assets: assets only
// for a build in the old layout, with the build's Worker module for one in the new layout (below).
// Nothing from the project's repository runs in the runner: no Wrangler, no npm, no repository
// config. The route and the DNS name come from the infra stack (D-357, O-112): this adapter never
// creates a route, a custom domain or a DNS record. It holds one allow-list per token, checked
// before every send: `ALLOWED_CALLS` with the staging deploy token as it is (Workers Scripts:
// Edit, D-445), and `D1_ALLOWED_CALLS` with the D1 token (D1 Edit only, D-445). It also sets a
// new project up and puts its product secrets (ADR 0118 slice 4, O-160, below).
//
// Cloudflare's docs, read 2026-11-08: "Direct Uploads" (developers.cloudflare.com/workers/
// static-assets/direct-upload/, last updated 2026-08-10) and the API reference pages "Create
// Worker Assets Upload Session", "Upload Worker Assets" and "Upload Worker"
// (developers.cloudflare.com/api/resources/workers/...). The calls, in order:
//
// 1. The upload session: `POST /accounts/{account_id}/workers/scripts/{script_name}/
//    assets-upload-session` with the API token as a bearer token and the JSON body
//    `{"manifest": {"/<path>": {"hash", "size"}}}`. A path key starts with `/` ("/blog/hello-
//    world.html would be a valid path key"); `size` is the file's size in bytes; `hash` is "a 32
//    hexadecimal character hash of the file", made as the guide's programmatic example makes it:
//    SHA-256 of the file's contents in base64 followed by its extension without the dot (Node's
//    `extname`), in hex, the first 32 characters. The answer's `result` has `jwt`, valid one hour,
//    and `buckets`, lists of hashes to upload together; files Cloudflare already holds are left out,
//    and with nothing to upload `buckets` is empty and `jwt` is already the completion token.
// 2. Each bucket: `POST /accounts/{account_id}/workers/assets/upload?base64=true` as
//    `multipart/form-data`, with the session's JWT as the bearer token, one part per hash, named
//    by the hash, holding the file's contents in base64, with the file's `Content-Type`, which
//    Cloudflare attaches when it serves the file (`application/null` for none). Once every file is
//    uploaded the answer is 201 with the completion token in `result.jwt`, valid one hour.
// 3. The Worker: `PUT /accounts/{account_id}/workers/scripts/{script_name}` as
//    `multipart/form-data` with one `metadata` part and no module part, the shape Wrangler sends
//    for an assets-only Worker: `{"assets": {"jwt": <completion token>, "config":
//    {"not_found_handling": "single-page-application"}}, "compatibility_date": "2026-10-26"}`.
//    `not_found_handling` serves the root `index.html` for a path with no file, as Launchpad's
//    `wrangler.jsonc` and CI's preview check do (O-111); the date is that file's. No `main_module`,
//    `bindings` or `run_worker_first` is sent, so no code runs: requests to static assets are free
//    (Cloudflare's "Billing and Limitations" for static assets).
// The API reference names `Workers Scripts Write` as the permission each of the three calls
// accepts: the token's Workers Scripts: Edit (D-353). Wrangler, read in the installed package at
// 4.152.0, makes the same hash with BLAKE3 instead of SHA-256 and sends the same metadata for an
// assets-only Worker; the guide's example uses SHA-256, which this follows (a first real run
// check, runbook step 16).
//
// A Worker with code (ADR 0118 slice 3, D-439, O-159). A build in the new layout
// (./site-files.ts) carries the Worker's bundled ES module, and call 3 then sends it as well; calls
// 1 and 2 do not change, and a build in the old layout (the rehearsal's) sends exactly what is
// described above. Call 3 for a build with a module is the same `PUT`, with two parts: `metadata`,
// then the module as a file part named `index.js` with the type `application/javascript+module`.
// The metadata, in this order: `main_module: "index.js"`; `bindings: []`, so no binding comes from
// the build (appendix G; the inherited `DB` is slice 4); `compatibility_date` and
// `compatibility_flags` from the build's manifest, which passed its allow-list
// (./deploy-manifest.ts); `keep_bindings: ["secret_text", "secret_key"]`, so the product secrets
// set on the Worker by the Set project secret form survive each deploy (D-440, ADR 0118 appendix
// D); and `assets` with the completion token and the runner's asset config plus
// `run_worker_first: ["/api/*"]`, so `/api` requests go to the Worker before any asset. Every
// other request that matches a file, and every browser navigation, is a free asset request
// (D-439, ADR 0118 appendix H); a request outside `/api` that matches no file and is not a
// navigation still reaches the Worker, which answers it as it chooses (the SPA page below).
// Read 2026-11-21: the API reference "Upload Worker" (`main_module`, the module part's types,
// `compatibility_date`, `compatibility_flags`, `keep_bindings` as "binding types to keep from
// previous_upload", `assets.config.run_worker_first` as path rules, and `Workers Scripts Write`
// among the accepted permissions), "Multipart upload metadata" (last updated 2026-11-11),
// "Direct Uploads" (2026-11-12: `main_module` with the assets' completion token), "Static
// Assets: Worker script" (2026-11-12: `run_worker_first` as a list of paths) and "Single Page
// Application (SPA)" (2026-10-12: with a Worker, `not_found_handling` and a compatibility date
// from 2025-04-01, a navigation that matches no file is served `index.html`, not the Worker).
// Wrangler 4.160.0, read in the installed package (`createWorkerUploadForm`), sends the same
// shape: `main_module`, `bindings`, the dates and flags, `keep_bindings: ["secret_text",
// "secret_key"]` on every deploy, `assets`, and each ES module as
// `application/javascript+module`. Not yet seen on a real upload: Cloudflare accepting this
// exact request with the staging deploy token, and secrets surviving a deploy. The first Worker
// deploy (slice 5's template, then a secret set in slice 7) shows both.
//
// The project's database on later deploys (ADR 0118 appendix F, O-160). An upload with a module
// sends `bindings: [{"type": "inherit", "name": "DB"}]` and goes to the Worker's path with
// `?bindings_inherit=strict`: Cloudflare carries `DB` over from the Worker's latest version, and
// "the upload will fail with error 10057 if any `inherit` type bindings cannot be resolved ...
// Without this, unresolvable inherit bindings are silently dropped" (API reference "Upload
// Worker", read 2026-11-21). So no database id is kept anywhere, and a Worker without `DB` (one
// the New project form did not set up) fails loudly as `database_binding_missing`, an
// infrastructure refusal. Wrangler 4.160.0 sends the same `{"name", "type": "inherit"}` for a
// binding it has no id for, and `bindings_inherit=strict` on every upload (with `excludeScript`,
// which the reference does not list and this adapter does not send). A build in the old layout
// sends no binding and no query, exactly as before.
//
// The project's D1 migrations (ADR 0118 slice 8, D-445, O-165). For a build with a Worker that
// carries `migrations/*.sql` files (./site-files.ts), once the core's required-secret check
// (below) has passed and before the three upload calls, the deploy applies the files its staging
// database has not recorded, with the D1 token. A build without one reads no D1 credential and
// makes no D1 call, so its requests are exactly those above. The database is found by the setup's
// exact-name lookup (step 1 below, `database_list`); none of the name is `database_missing`, an
// infrastructure refusal, since only the New project form makes it. Then each call is
// `POST /accounts/{account_id}/d1/database/{database_id}/query` with the JSON body `{"sql": ...}`:
// 1. `migrations_table`: Wrangler's own table, `CREATE TABLE IF NOT EXISTS "d1_migrations"(id
//    INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT
//    CURRENT_TIMESTAMP NOT NULL);` with Wrangler's spacing, so `wrangler d1 migrations list` and
//    this deploy agree on what is applied;
// 2. `migrations_list`: `SELECT name FROM "d1_migrations" ORDER BY id`, reading only the names;
// 3. `migration_apply`, for each file not listed, in name order, one at a time, stopping at the
//    first that fails: the file's text, a newline, `INSERT INTO "d1_migrations" (name)`, a
//    newline and `values ('<name>');`, the query Wrangler's `d1 migrations apply` builds
//    (`buildMigrationQuery`). The name is written into the text as Wrangler writes it, not sent
//    in `params`: the reference does not say how `params` bind across several statements. It
//    passed the build's name rule (letters, digits, `_`, `-`, then `.sql`), so it holds no quote.
// Read 2026-11-22: the API reference "Query D1 Database" (`sql` "Supports multiple statements,
// joined by semicolons, which will be executed as a batch"; `params` a list of strings; `result` a
// list of `{meta, results, success}`; D1 Write among the accepted permissions); "D1 Database", the
// Worker API (last updated 2026-06-22: "Batched statements are SQL transactions. If a statement
// in the sequence fails ... it aborts or rolls back the entire sequence"); Wrangler's commands
// page for `d1 migrations apply` ("If applying a migration results in an error, this migration
// will be rolled back"); "Debug D1" (2026-11-20: code 7500 for an error SQLite reports, or a
// platform failure; 7403 and 10000 for the token's rights, 7404 a database not found, 7406 a
// limit, 7429 an overloaded database); and Wrangler 4.160.1's source (the table, the list and the
// apply query, as above). So a migration and its record commit together or not at all. The record
// is the last statement, so even if they did not, a migration that stopped half way is never
// recorded, and the next deploy runs it again and fails in sight rather than skipping it. A file
// changed after it was applied is not applied again, as with Wrangler: the table keeps names only.
// A `migration_apply` that D1 answers with 400 and code 7500, and none of the codes above that
// name the token, the database, a limit or load, is the migration's own SQL error. The names are
// read again first: a file listed by then was applied by another deploy at the same moment, and
// this one goes on. Otherwise the deploy is refused as `migration_failed`, a `file_set` refusal
// like a refused file set, the change's own failure, its text naming the file, with the call, the
// status and the codes; never the SQL, a row or D1's message. Every other refusal of these calls
// is infrastructure, as below.
//
// A new project's setup (`setUp`, ADR 0118 appendix C steps 1 and 2, D-438, D-447, O-160), each
// step found before it is made, so running the New project form again makes nothing twice:
// 1. The database, with the D1 token: `GET /accounts/{account_id}/d1/database?name=<slug>-staging&
//    per_page=100` ("List D1 Databases": `name` is "a database name to search for", so only an
//    exact match of `result[].name` counts, and its `uuid` is the id), then only when none matches
//    `POST /accounts/{account_id}/d1/database` with `{"name": "<slug>-staging",
//    "primary_location_hint": "enam"}` ("Create D1 Database": the answer's `result.uuid`). Two
//    exact matches, or a full page with none, refuse (`database_ambiguous`): a later page could
//    hold it. The id goes only into the placeholder's binding: never logged, returned or kept.
// 2. The placeholder Worker, with the staging deploy token: `GET /accounts/{account_id}/workers/
//    scripts` ("List Worker Scripts": `result[].id` is "the name used to identify the script"). If
//    `<slug>-staging` is listed, nothing is uploaded, so a real build is never replaced. If not,
//    the three upload calls above send ./placeholder-site.ts: its page as the one asset, its module
//    as `index.js`, and `bindings: [{"type": "d1", "name": "DB", "database_id": <id>}]` (the API
//    reference's field; Wrangler 4.160.0 still sends the deprecated `id`), so the route has a
//    Worker to invoke (O-140) and the template's first deploy can inherit `DB`.
//
// A project's R2 bucket (ADR 0122, D-563), only for a project that asked for object storage: the
// setup's request says `objectStorage`, and a deploy reads it from the project's row. A project
// without it makes no R2 call and sends exactly the requests above.
// - In `setUp`, between steps 1 and 2, with the R2 token (Workers R2 Storage: Edit only): `GET
//   /accounts/{account_id}/r2/buckets/<slug>-staging`, which answers the bucket, or 404 when there
//   is none; then only when there is none `POST /accounts/{account_id}/r2/buckets` with
//   `{"name": "<slug>-staging", "locationHint": "enam"}` (the database's hint, D-447). Answers
//   `found`, `created` or, in a dry run, `would_create`. The placeholder then also carries
//   `{"type": "r2_bucket", "name": "BUCKET", "bucket_name": "<slug>-staging"}`.
// - In `deploy`, an upload with a module also sends that binding. An R2 binding names the bucket,
//   not an id, so nothing is inherited or kept: every deploy binds it again, and a project whose
//   row gains object storage later gets it on its next deploy. A bucket that does not exist makes
//   Cloudflare refuse the upload; its error code is not yet seen on a real upload, so it is the
//   plain `cloudflare_refused` with the call, the status and the codes until a first run names it.
// The R2 token has its own allow-list, `R2_ALLOWED_CALLS`: the one get and the one create, on a
// name ending in `-staging` only, so it cannot list, empty or delete any bucket, Foreman's state
// bucket included (ADR 0110). Binding a bucket on upload needs no R2 right: the staging deploy
// token is not widened. Read 2026-12-14 through Cloudflare's documentation search: the R2
// "Bindings" pages (`r2_buckets` with `binding` and `bucket_name`), "Data location" (location
// hints), the R2 token permission groups ("Workers R2 Storage Write", per account) and the API's
// "Create bucket" example. Not yet seen on a real call: the upload metadata's `r2_bucket` type and
// `bucket_name` field as the API takes them, the get's 404 and the create's `locationHint`. The
// first project that asks for storage shows them (ADR 0122, How success is judged).
//
// Product secrets (`putSecret` and `listSecretNames`, ADR 0118 appendix D, D-440, O-160), with the
// staging deploy token, on `<slug>-staging` only: the allow-list admits the secrets path for a
// name ending in `-staging` and no other, and the name comes from the slug, never from the
// caller. `PUT /accounts/{account_id}/workers/scripts/<slug>-staging/secrets` with `{"name",
// "text", "type": "secret_text"}` ("Add a secret to a Worker script"), and `GET` on the same path
// ("List secrets bound to a Worker script": names and types). A name follows the manifest's rule
// (./deploy-manifest.ts), a value is 1 byte to 5 KiB of UTF-8 ("Workers platform limits": 5 KB a
// variable). The value is sent once and is never logged, kept, returned or put in an error, and
// Cloudflare's answer to the put is not read beyond `success`.
//
// The required-secret check (D-448, O-163) is the core's (src/core/staging-deploy.ts): for a build
// with a Worker module, `deploy` calls the request's `beforeWorkerUpload` with the manifest's
// required names once the file set has passed and before any credential is read or anything is
// sent. A refusal it returns is the deploy's answer, and no migration is applied and nothing is
// uploaded. So a deploy goes: the file set, the required secrets, the migrations, the upload.
//
// Every refusal but a failed migration's is infrastructure, with fixed text: a credential missing
// or malformed, Cloudflare refusing the token (401 or 403), refusing the request (another 4xx),
// failing (429 or 5xx), not answering, or answering in a shape the docs do not give. A refusal by
// Cloudflare also names the call it came from (`upload_session`, `asset_upload`, `worker_upload`,
// from O-160 `worker_list`, `secret_put`, `secret_list`, `database_list` and `database_create`,
// from O-165 `migrations_table`, `migrations_list` and `migration_apply`, and from ADR 0122
// `bucket_get` and `bucket_create`), the HTTP status and
// Cloudflare's numeric error codes (`errors[].code`), so a refusal can be told apart without
// guessing (O-139). Cloudflare's own error messages are never kept, logged or returned, since they
// can name ids, SQL or rows. The tokens, the JWTs, the database id, a secret's value, a
// migration's SQL and what a query answers are never logged or returned.
import { createHash } from "node:crypto";
import { posix } from "node:path";

import {
  PRODUCT_SECRET_VALUE_MAX_BYTES,
  isProductSecretName,
  isProductSecretValue,
  type BucketStep,
  type DatabaseStep,
  type DeployTarget,
  type ProjectSetUp,
  type ProjectSetUpRequest,
  type SecretNames,
  type SecretPut,
  type TargetRefusal,
} from "../../core/deploy-target.ts";
import {
  isProjectDisplayName,
  isProjectEntrySlug,
  isProjectPurpose,
} from "../../core/project-entry.ts";
import { PROJECT_SLUG } from "../../core/project-repository.ts";
import type { Project } from "../../core/store.ts";
import type {
  DeployRefusalDetail,
  StagingRefusal,
  StagingUpload,
  WorkerDeploy,
} from "../../core/staging-deploy.ts";
import {
  PLACEHOLDER_MODULE,
  PLACEHOLDER_PAGE_FILE,
  placeholderPage,
} from "./placeholder-site.ts";
import {
  MIGRATION_NAME,
  readSiteFiles,
  type SiteFile,
  type SiteWorker,
} from "./site-files.ts";

/** Cloudflare's API, under which every path below is sent. */
export const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";

/** The asset configuration the runner sets on every staging Worker (see the header). */
export const STAGING_ASSET_CONFIG = { not_found_handling: "single-page-application" };

/** The compatibility date sent with the Worker: the date in Launchpad's `wrangler.jsonc`. */
export const STAGING_COMPATIBILITY_DATE = "2026-10-26";

/** The module's name in an upload with code, and the type of its part (see the header). */
export const WORKER_MAIN_MODULE = "index.js";
export const WORKER_MODULE_TYPE = "application/javascript+module";

/** The binding types each upload with code keeps from the Worker's last version (D-440). */
export const STAGING_KEEP_BINDINGS: readonly string[] = ["secret_text", "secret_key"];

/** The paths that go to the Worker's code before any asset (D-439); the rest are assets first. */
export const STAGING_RUN_WORKER_FIRST: readonly string[] = ["/api/*"];

/** The project's database binding, the one binding Foreman sets (ADR 0118 appendix E, O-160). */
export const DATABASE_BINDING_NAME = "DB";

/** The project's bucket binding, for a project with object storage (ADR 0122). */
export const BUCKET_BINDING_NAME = "BUCKET";

/**
 * What an upload with code binds: `DB` carried over, or by id on the placeholder only (O-160);
 * and for a project with object storage its bucket, by name (ADR 0122).
 */
export type WorkerBinding =
  | { type: "inherit"; name: string }
  | { type: "d1"; name: string; database_id: string }
  | { type: "r2_bucket"; name: string; bucket_name: string };

/** The bucket binding for a project's staging bucket, named as its Worker (ADR 0122). */
export function bucketBinding(bucket: string): WorkerBinding {
  return { type: "r2_bucket", name: BUCKET_BINDING_NAME, bucket_name: bucket };
}

/** Where a project's staging bucket is made: Eastern North America, as its database (D-447). */
export const STAGING_BUCKET_LOCATION = "enam";

/** Every upload of a build with a Worker inherits the database binding strictly (O-160). */
export const INHERITED_DATABASE_BINDING: WorkerBinding = {
  type: "inherit",
  name: DATABASE_BINDING_NAME,
};

/** The query that makes an inherited binding that cannot be carried over fail the upload. */
export const BINDINGS_INHERIT_STRICT = "?bindings_inherit=strict";

/** Cloudflare's error for an `inherit` binding it cannot resolve (API reference "Upload Worker"). */
export const INHERIT_UNRESOLVED_CODE = 10057;

/** Where a project's staging database is made: Eastern North America (D-447). */
export const STAGING_DATABASE_LOCATION = "enam";

/** The size of the one page of databases read by name; a full page without the name refuses. */
export const DATABASE_LIST_PAGE = 100;

/** The table applied D1 migrations are recorded in: Wrangler's default (O-165). */
export const MIGRATIONS_TABLE = "d1_migrations";

/** Wrangler 4.160.1's `getCreateMigrationsTableQuery` for that table, byte for byte (O-165). */
export const CREATE_MIGRATIONS_TABLE = [
  `CREATE TABLE IF NOT EXISTS "${MIGRATIONS_TABLE}"(`,
  "\t\tid         INTEGER PRIMARY KEY AUTOINCREMENT,",
  "\t\tname       TEXT UNIQUE,",
  "\t\tapplied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL",
  ");",
].join("\n");

/** The names of the applied migrations, and nothing else of the table (O-165). */
export const LIST_MIGRATIONS = `SELECT name FROM "${MIGRATIONS_TABLE}" ORDER BY id`;

/**
 * The query that applies one migration with its record, as Wrangler's `buildMigrationQuery`
 * builds it: the file's text, then the record's insert with the name written in (see the header).
 */
export function migrationQuery(migration: SiteFile): string {
  if (!MIGRATION_NAME.test(migration.path)) {
    throw new Error("a migration's name must follow the build's name rule");
  }
  const sql = Buffer.from(migration.bytes).toString("utf8");
  return `${sql}\nINSERT INTO "${MIGRATIONS_TABLE}" (name)\nvalues ('${migration.path}');`;
}

/** D1's code for an error SQLite reported, or a platform failure ("Debug D1"). */
export const D1_SQL_ERROR_CODE = 7500;

/** D1's codes that name the token, the database, a limit or load, never the SQL ("Debug D1"). */
export const D1_NOT_SQL_CODES: readonly number[] = [7403, 7404, 7406, 7429, 10000];

/**
 * The text of a migration the staging database refused as SQL (O-165): the file's name, which
 * passed the build's name rule, and never its SQL or D1's message.
 */
export function migrationFailedText(name: string): string {
  return `the migration ${name} failed on the staging database; nothing after it was applied or uploaded`;
}

/** The largest product secret value, in UTF-8 bytes ("Workers platform limits": 5 KB; the core's). */
export const SECRET_VALUE_MAX_BYTES = PRODUCT_SECRET_VALUE_MAX_BYTES;

/** The secret binding types a list of the Worker's secrets reports. */
const SECRET_TYPES: readonly unknown[] = ["secret_text", "secret_key"];

/** Cloudflare's longest Worker name. */
const WORKER_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const ACCOUNT_ID = /^[0-9a-f]{32}$/;
const HASH = /^[0-9a-f]{32}$/;
/** A D1 database id: a UUID, as "List D1 Databases" and "Create D1 Database" give `uuid`. */
const DATABASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A Cloudflare API token as the runner reads it: printable, no space, a sane length. */
const API_TOKEN = /^[A-Za-z0-9_-]{20,200}$/;

/** The project's staging Worker, as the infra stack's route names it (O-112). */
export function stagingWorkerName(slug: string): string | null {
  if (!PROJECT_SLUG.test(slug)) return null;
  const name = `${slug}-staging`;
  return WORKER_NAME.test(name) ? name : null;
}

/**
 * The project's staging D1 database, named as its Worker (D-447, ADR 0118 appendix E item 8), for
 * a slug that follows the project file's rule (the New project form's).
 */
export function stagingDatabaseName(slug: string): string | null {
  return isProjectEntrySlug(slug) ? stagingWorkerName(slug) : null;
}

/**
 * The project's staging R2 bucket (ADR 0122), named as its database and Worker. The slug rule (at
 * most 47 characters) keeps it within R2's 3 to 63 lowercase letters, digits and hyphens.
 */
export function stagingBucketName(slug: string): string | null {
  return stagingDatabaseName(slug);
}

/** A Cloudflare credential: the account and one API token. */
export interface CloudflareCredentials {
  /** The account the staging Workers live in, 32 hex characters (an id, kept as a secret, D-361). */
  accountId: string;
  token: string;
}

/**
 * The deploy credential (D-353): one Cloudflare API token with Workers Scripts: Edit only. Read
 * each time it is needed. Refuses with `NotBuiltError` until it exists.
 */
export interface StagingDeployCredentials {
  read(): Promise<CloudflareCredentials>;
}

/**
 * The D1 credential (D-445): one account-owned token with D1 Edit only, for the databases (O-160)
 * and their migrations (O-165). Read each time by `setUp`, and by a deploy only for a build that
 * carries migrations.
 */
export interface D1Credentials {
  read(): Promise<CloudflareCredentials>;
}

/**
 * The R2 credential (ADR 0122): one account-owned token with Workers R2 Storage: Edit only, for
 * the projects' staging buckets. Read only by `setUp`, and only for a project that asked for
 * object storage.
 */
export interface R2Credentials {
  read(): Promise<CloudflareCredentials>;
}

/** A plain form field, or a file part with its name and type. */
export type CloudflareFormPart =
  | { name: string; value: string }
  | { name: string; filename: string; contentType: string; value: string };

/** One request to Cloudflare's API. `path` is under `CLOUDFLARE_API`, never a full URL. */
export interface CloudflareRequest {
  method: "GET" | "POST" | "PUT";
  path: string;
  /** The API token, or the upload session's JWT. Never logged. */
  bearer: string;
  json?: unknown;
  form?: CloudflareFormPart[];
}

/** Cloudflare's answer: its status, and its body parsed as JSON (null when it is not JSON). */
export interface CloudflareAnswer {
  status: number;
  body: unknown;
}

/** The HTTP port. The real one is `createCloudflareHttp`; tests pass a fake. */
export interface CloudflareHttp {
  send(request: CloudflareRequest): Promise<CloudflareAnswer>;
}

/** One request an allow-list admits, by method and path. */
export interface AllowedCall {
  method: string;
  path: RegExp;
}

/**
 * The only requests this adapter can send with the staging deploy token (and the upload session's
 * JWT). Anything else is refused before it is sent.
 */
export const ALLOWED_CALLS: readonly AllowedCall[] = [
  // The staging upload (O-116, O-159), also the placeholder's (O-160).
  {
    method: "POST",
    path: /^\/accounts\/[0-9a-f]{32}\/workers\/scripts\/[a-z0-9][a-z0-9-]{0,62}\/assets-upload-session$/,
  },
  {
    method: "POST",
    path: /^\/accounts\/[0-9a-f]{32}\/workers\/assets\/upload\?base64=true$/,
  },
  {
    method: "PUT",
    path: /^\/accounts\/[0-9a-f]{32}\/workers\/scripts\/[a-z0-9][a-z0-9-]{0,62}$/,
  },
  // The upload of a build with a Worker, `DB` inherited strictly (O-160).
  {
    method: "PUT",
    path: /^\/accounts\/[0-9a-f]{32}\/workers\/scripts\/[a-z0-9][a-z0-9-]{0,62}\?bindings_inherit=strict$/,
  },
  // Whether the Worker exists, before the placeholder (O-160).
  { method: "GET", path: /^\/accounts\/[0-9a-f]{32}\/workers\/scripts$/ },
  // A product secret, on a staging Worker only (D-440, O-160).
  {
    method: "PUT",
    path: /^\/accounts\/[0-9a-f]{32}\/workers\/scripts\/[a-z0-9][a-z0-9-]{0,54}-staging\/secrets$/,
  },
  {
    method: "GET",
    path: /^\/accounts\/[0-9a-f]{32}\/workers\/scripts\/[a-z0-9][a-z0-9-]{0,54}-staging\/secrets$/,
  },
];

/**
 * The only requests this adapter can send with the D1 token (D-445, O-160, O-165): a staging
 * database looked up by name, a database made, and a query on one database by its id, which only a
 * deploy's migrations send. No raw query, export, import, delete or other D1 call.
 */
export const D1_ALLOWED_CALLS: readonly AllowedCall[] = [
  {
    method: "GET",
    path: /^\/accounts\/[0-9a-f]{32}\/d1\/database\?name=[a-z0-9][a-z0-9-]{0,54}-staging&per_page=100$/,
  },
  { method: "POST", path: /^\/accounts\/[0-9a-f]{32}\/d1\/database$/ },
  // A staging database's migrations at a deploy (O-165).
  {
    method: "POST",
    path: /^\/accounts\/[0-9a-f]{32}\/d1\/database\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/query$/,
  },
];

/**
 * The only requests this adapter can send with the R2 token (ADR 0122): a staging bucket read by
 * its name, and a bucket made. No list, object, lifecycle, delete or other R2 call, and no name
 * that does not end in `-staging`.
 */
export const R2_ALLOWED_CALLS: readonly AllowedCall[] = [
  {
    method: "GET",
    path: /^\/accounts\/[0-9a-f]{32}\/r2\/buckets\/[a-z0-9][a-z0-9-]{0,54}-staging$/,
  },
  { method: "POST", path: /^\/accounts\/[0-9a-f]{32}\/r2\/buckets$/ },
];

/**
 * Throws unless the request is one of the allow-list's calls (the staging deploy token's unless
 * another is given), by method and path. Checked before every send, so no code path can reach a
 * route, a custom domain, a zone or DNS, or use a token for another's calls.
 */
export function assertAllowedCall(
  request: Pick<CloudflareRequest, "method" | "path">,
  allowed: readonly AllowedCall[] = ALLOWED_CALLS,
): void {
  if (!allowed.some((c) => c.method === request.method && c.path.test(request.path))) {
    throw new Error("the deploy adapter may not send this request");
  }
}

/** The fixed text of each refusal of a deploy. None names an id, a token or Cloudflare's message. */
export const CLOUDFLARE_REFUSALS = {
  bad_project: "the project's slug does not make a staging Worker name",
  credential_unavailable: "the staging deploy credential is not available",
  credential_malformed: "the staging deploy credential is not in the expected shape",
  credential_refused: "Cloudflare refused the staging deploy credential",
  cloudflare_refused: "Cloudflare refused the staging upload",
  cloudflare_unavailable:
    "Cloudflare failed or limited the staging upload; it is tried again",
  cloudflare_unreachable: "Cloudflare did not answer the staging upload",
  unexpected_answer:
    "Cloudflare answered the staging upload in a shape its docs do not give",
  database_binding_missing:
    "the staging Worker has no DB binding to carry over; the New project form sets the project's database up",
  // The migrations (O-165), with the D1 token.
  database_credential_unavailable: "the D1 credential is not available",
  database_credential_malformed: "the D1 credential is not in the expected shape",
  database_credential_refused: "Cloudflare refused the D1 credential",
  database_missing:
    "Cloudflare lists no staging D1 database for the project; the New project form sets the project's database up",
  database_ambiguous:
    "Cloudflare lists more than one D1 database of the project's name, or too many like it to tell",
} as const;

export type CloudflareRefusal = keyof typeof CLOUDFLARE_REFUSALS;

/** The fixed text of each refusal of a project's setup (O-160). None names an id or a token. */
export const SETUP_REFUSALS = {
  bad_project: "the project's slug does not make a staging Worker and database name",
  bad_placeholder:
    "the project's display name or purpose does not follow the project file's rules",
  credential_unavailable: CLOUDFLARE_REFUSALS.credential_unavailable,
  credential_malformed: CLOUDFLARE_REFUSALS.credential_malformed,
  credential_refused: CLOUDFLARE_REFUSALS.credential_refused,
  database_credential_unavailable: CLOUDFLARE_REFUSALS.database_credential_unavailable,
  database_credential_malformed: CLOUDFLARE_REFUSALS.database_credential_malformed,
  database_credential_refused: CLOUDFLARE_REFUSALS.database_credential_refused,
  database_ambiguous: CLOUDFLARE_REFUSALS.database_ambiguous,
  // The bucket (ADR 0122), with the R2 token.
  bucket_credential_unavailable: "the R2 credential is not available",
  bucket_credential_malformed: "the R2 credential is not in the expected shape",
  bucket_credential_refused: "Cloudflare refused the R2 credential",
  cloudflare_refused: "Cloudflare refused a step of the project's setup",
  cloudflare_unavailable:
    "Cloudflare failed or limited a step of the project's setup; running it again tries again",
  cloudflare_unreachable: "Cloudflare did not answer a step of the project's setup",
  unexpected_answer:
    "Cloudflare answered a step of the project's setup in a shape its docs do not give",
} as const;

/** The fixed text of each refusal of a secret call (O-160). None names a value or a token. */
export const SECRET_REFUSALS = {
  bad_project: CLOUDFLARE_REFUSALS.bad_project,
  bad_secret_name:
    "the secret's name is not 1 to 64 uppercase letters, digits or underscores starting with a letter, or it is DB, ASSETS or BUCKET",
  bad_secret_value: "the secret's value is empty or larger than 5 KiB",
  credential_unavailable: CLOUDFLARE_REFUSALS.credential_unavailable,
  credential_malformed: CLOUDFLARE_REFUSALS.credential_malformed,
  credential_refused: CLOUDFLARE_REFUSALS.credential_refused,
  cloudflare_refused: "Cloudflare refused the call on the staging Worker's secrets",
  cloudflare_unavailable:
    "Cloudflare failed or limited the call on the staging Worker's secrets",
  cloudflare_unreachable:
    "Cloudflare did not answer the call on the staging Worker's secrets",
  unexpected_answer:
    "Cloudflare answered the call on the staging Worker's secrets in a shape its docs do not give",
} as const;

type Reason =
  | CloudflareRefusal
  | keyof typeof SETUP_REFUSALS
  | keyof typeof SECRET_REFUSALS
  /** A migration the staging database refused as SQL: the build's, its text made from its name. */
  | "migration_failed";

/** The calls, by the fixed names a refusal reports (O-139). */
export type CloudflareCall =
  | "upload_session"
  | "asset_upload"
  | "worker_upload"
  | "worker_list"
  | "secret_put"
  | "secret_list"
  | "database_list"
  | "database_create"
  | "migrations_table"
  | "migrations_list"
  | "migration_apply"
  | "bucket_get"
  | "bucket_create";

/** The most of Cloudflare's numeric error codes a refusal keeps. */
const MAX_ERROR_CODES = 5;

class Refused extends Error {
  readonly reason: Reason;
  readonly detail: DeployRefusalDetail | undefined;
  /** For `migration_failed`: the file's name, which passed the build's name rule. */
  readonly migration: string | undefined;
  constructor(reason: Reason, detail?: DeployRefusalDetail, migration?: string) {
    super(reason);
    this.name = "Refused";
    this.reason = reason;
    this.detail = detail;
    this.migration = migration;
  }
}

/**
 * The refusal an operation returns for a thrown `Refused`, with the text from its own table.
 * Anything else, a reason included that the operation cannot give, is a fault of this code and is
 * thrown again.
 */
function refusalOf(
  table: Readonly<Record<string, string>>,
  error: unknown,
): TargetRefusal {
  if (!(error instanceof Refused) || !Object.hasOwn(table, error.reason)) throw error;
  return {
    outcome: "refused",
    reason: error.reason,
    text: table[error.reason] as string,
    ...(error.detail ? { detail: error.detail } : {}),
  };
}

/** Cloudflare's numeric error codes from its answer, never its messages. */
function errorCodes(body: unknown): number[] {
  if (!isRecord(body) || !Array.isArray(body.errors)) return [];
  return body.errors
    .flatMap((error) => {
      const code = isRecord(error) ? error.code : undefined;
      return typeof code === "number" &&
        Number.isInteger(code) &&
        code >= 0 &&
        code <= 9_999_999
        ? [code]
        : [];
    })
    .slice(0, MAX_ERROR_CODES);
}

/** The types Cloudflare attaches when it serves a file, by extension; text types are UTF-8. */
const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  map: "application/json",
  webmanifest: "application/manifest+json",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml",
  csv: "text/csv; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  pdf: "application/pdf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
};

/** The file's extension without its dot, as Node's `extname` gives it ("" for none). */
const extensionOf = (path: string): string => posix.extname(path).slice(1);

/** The type Cloudflare serves the file with; `application/null` asks for none (the guide). */
export function contentTypeOf(path: string): string {
  return CONTENT_TYPES[extensionOf(path).toLowerCase()] ?? "application/null";
}

/** The manifest hash: SHA-256 of the base64 contents and the extension, first 32 hex characters. */
export function assetHash(file: SiteFile): string {
  const base64 = Buffer.from(file.bytes).toString("base64");
  return createHash("sha256")
    .update(base64 + extensionOf(file.path))
    .digest("hex")
    .slice(0, 32);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The calls made with the D1 token, whose 401 or 403 is that token's refusal. */
const DATABASE_CALLS: readonly CloudflareCall[] = [
  "database_list",
  "database_create",
  "migrations_table",
  "migrations_list",
  "migration_apply",
];

/** The calls made with the R2 token, whose 401 or 403 is that token's refusal. */
const BUCKET_CALLS: readonly CloudflareCall[] = ["bucket_get", "bucket_create"];

/** The answer's `result`, when Cloudflare says it succeeded; a refusal naming the call otherwise. */
function resultOf(
  call: CloudflareCall,
  answer: CloudflareAnswer,
  accepted: readonly number[],
): unknown {
  const { status, body } = answer;
  const codes = errorCodes(body);
  const detail: DeployRefusalDetail = {
    call,
    status,
    ...(codes.length ? { codes } : {}),
  };
  if (status === 401 || status === 403) {
    throw new Refused(
      DATABASE_CALLS.includes(call)
        ? "database_credential_refused"
        : BUCKET_CALLS.includes(call)
          ? "bucket_credential_refused"
          : "credential_refused",
      detail,
    );
  }
  if (status === 429 || status >= 500) {
    throw new Refused("cloudflare_unavailable", detail);
  }
  if (!accepted.includes(status)) {
    throw new Refused(
      status >= 400 ? "cloudflare_refused" : "unexpected_answer",
      detail,
    );
  }
  if (!isRecord(body) || body.success !== true) {
    throw new Refused("unexpected_answer", detail);
  }
  return body.result;
}

/**
 * A D1 query's `result`: one entry per statement, none failed ("Query D1 Database"). Nothing in it
 * is kept but what the caller reads, and nothing of it is ever logged or returned.
 */
function queryResults(
  call: CloudflareCall,
  answer: CloudflareAnswer,
): Record<string, unknown>[] {
  const result = resultOf(call, answer, [200]);
  if (
    !Array.isArray(result) ||
    result.length === 0 ||
    !result.every((r) => isRecord(r) && r.success !== false)
  ) {
    throw new Refused("unexpected_answer", { call, status: answer.status });
  }
  return result as Record<string, unknown>[];
}

/**
 * Whether D1 refused a migration's own SQL: 400 with code 7500 and none of the codes that name
 * the token, the database, a limit or load (see the header).
 */
function isMigrationSqlError(error: unknown): error is Refused {
  if (!(error instanceof Refused) || error.reason !== "cloudflare_refused")
    return false;
  const codes = error.detail?.codes ?? [];
  return (
    error.detail?.call === "migration_apply" &&
    error.detail.status === 400 &&
    codes.includes(D1_SQL_ERROR_CODE) &&
    !codes.some((code) => D1_NOT_SQL_CODES.includes(code))
  );
}

const jwtOf = (result: unknown): string | null =>
  isRecord(result) &&
  typeof result.jwt === "string" &&
  result.jwt !== "" &&
  result.jwt.length <= 8192
    ? result.jwt
    : null;

export interface CloudflareStagingTargetOptions {
  credentials: StagingDeployCredentials;
  /** The D1 token, read only by `setUp` (D-445, O-160). */
  d1Credentials: D1Credentials;
  /** The R2 token, read only by `setUp` for a project with object storage (ADR 0122). */
  r2Credentials: R2Credentials;
  http: CloudflareHttp;
}

/**
 * The Worker upload's metadata: today's assets-only shape without code, or the module's shape
 * with it (see the header). Bindings never come from the build: only those given here, `DB`
 * inherited on a deploy or bound by id on the placeholder (O-160), and the bucket by name for a
 * project with object storage (ADR 0122).
 */
export function workerMetadata(
  completion: string,
  code?: SiteWorker,
  bindings: readonly WorkerBinding[] = [],
): unknown {
  if (!code) {
    return {
      assets: { jwt: completion, config: STAGING_ASSET_CONFIG },
      compatibility_date: STAGING_COMPATIBILITY_DATE,
    };
  }
  return {
    main_module: WORKER_MAIN_MODULE,
    bindings,
    compatibility_date: code.manifest.compatibilityDate,
    compatibility_flags: code.manifest.compatibilityFlags,
    keep_bindings: STAGING_KEEP_BINDINGS,
    assets: {
      jwt: completion,
      config: { ...STAGING_ASSET_CONFIG, run_worker_first: STAGING_RUN_WORKER_FIRST },
    },
  };
}

/** The placeholder's site and module (./placeholder-site.ts), as a build would carry them. */
function placeholderBuild(
  displayName: string,
  purpose: string,
): { files: SiteFile[]; code: SiteWorker } {
  return {
    files: [
      {
        path: PLACEHOLDER_PAGE_FILE,
        bytes: new Uint8Array(Buffer.from(placeholderPage(displayName, purpose))),
      },
    ],
    code: {
      module: PLACEHOLDER_MODULE,
      manifest: {
        compatibilityDate: STAGING_COMPATIBILITY_DATE,
        compatibilityFlags: [],
        requiredSecrets: [],
      },
      migrations: [],
    },
  };
}

export function createCloudflareStagingTarget({
  credentials,
  d1Credentials,
  r2Credentials,
  http,
}: CloudflareStagingTargetOptions): DeployTarget {
  /** Sends one request after checking it is one of the allow-list's calls. */
  async function sendWith(
    allowed: readonly AllowedCall[],
    call: CloudflareCall,
    request: CloudflareRequest,
  ): Promise<CloudflareAnswer> {
    assertAllowedCall(request, allowed);
    try {
      return await http.send(request);
    } catch {
      throw new Refused("cloudflare_unreachable", { call });
    }
  }
  /** With the staging deploy token (or the session's JWT). */
  const send = (call: CloudflareCall, request: CloudflareRequest) =>
    sendWith(ALLOWED_CALLS, call, request);
  /** With the D1 token. */
  const sendD1 = (call: CloudflareCall, request: CloudflareRequest) =>
    sendWith(D1_ALLOWED_CALLS, call, request);
  /** With the R2 token. */
  const sendR2 = (call: CloudflareCall, request: CloudflareRequest) =>
    sendWith(R2_ALLOWED_CALLS, call, request);

  const CREDENTIAL_REFUSALS = {
    staging: ["credential_unavailable", "credential_malformed"],
    database: ["database_credential_unavailable", "database_credential_malformed"],
    bucket: ["bucket_credential_unavailable", "bucket_credential_malformed"],
  } as const satisfies Record<string, readonly [Reason, Reason]>;

  async function readCredentials(
    port: StagingDeployCredentials | D1Credentials | R2Credentials,
    which: keyof typeof CREDENTIAL_REFUSALS,
  ): Promise<CloudflareCredentials> {
    const [unavailable, malformed] = CREDENTIAL_REFUSALS[which];
    let read: CloudflareCredentials;
    try {
      read = await port.read();
    } catch {
      throw new Refused(unavailable);
    }
    if (!ACCOUNT_ID.test(read.accountId) || !API_TOKEN.test(read.token)) {
      throw new Refused(malformed);
    }
    return read;
  }

  async function upload(
    { accountId, token }: CloudflareCredentials,
    worker: string,
    files: SiteFile[],
    code: SiteWorker | undefined,
    bindings: readonly WorkerBinding[],
  ): Promise<void> {
    const account = `/accounts/${accountId}`;
    const byHash = new Map<string, SiteFile>();
    const manifest: Record<string, { hash: string; size: number }> = {};
    for (const file of files) {
      const hash = assetHash(file);
      byHash.set(hash, file);
      manifest[`/${file.path}`] = { hash, size: file.bytes.length };
    }

    // 1. The upload session.
    const sessionAnswer = await send("upload_session", {
      method: "POST",
      path: `${account}/workers/scripts/${worker}/assets-upload-session`,
      bearer: token,
      json: { manifest },
    });
    const session = resultOf("upload_session", sessionAnswer, [200, 201]);
    const sessionJwt = jwtOf(session);
    const buckets = isRecord(session) ? (session.buckets ?? []) : null;
    if (
      sessionJwt === null ||
      !Array.isArray(buckets) ||
      !buckets.every(
        (b) =>
          Array.isArray(b) &&
          b.length > 0 &&
          b.every((h) => typeof h === "string" && HASH.test(h) && byHash.has(h)),
      )
    ) {
      throw new Refused("unexpected_answer", {
        call: "upload_session",
        status: sessionAnswer.status,
      });
    }

    // 2. The buckets. With none, the session's JWT is already the completion token.
    let completion: string | null = buckets.length === 0 ? sessionJwt : null;
    for (const bucket of buckets as string[][]) {
      const answer = await send("asset_upload", {
        method: "POST",
        path: `${account}/workers/assets/upload?base64=true`,
        bearer: sessionJwt,
        form: [...new Set(bucket)].map((hash) => {
          const file = byHash.get(hash) as SiteFile;
          return {
            name: hash,
            filename: hash,
            contentType: contentTypeOf(file.path),
            value: Buffer.from(file.bytes).toString("base64"),
          };
        }),
      });
      completion =
        jwtOf(resultOf("asset_upload", answer, [200, 201, 202])) ?? completion;
    }
    if (completion === null) {
      throw new Refused("unexpected_answer", { call: "asset_upload" });
    }

    // 3. The Worker: the assets and their config, and the build's module when it has one, with
    // `DB` inherited strictly when a binding is (O-160).
    const form: CloudflareFormPart[] = [
      {
        name: "metadata",
        value: JSON.stringify(workerMetadata(completion, code, bindings)),
      },
    ];
    if (code) {
      form.push({
        name: WORKER_MAIN_MODULE,
        filename: WORKER_MAIN_MODULE,
        contentType: WORKER_MODULE_TYPE,
        value: code.module,
      });
    }
    const strict = code !== undefined && bindings.some((b) => b.type === "inherit");
    try {
      resultOf(
        "worker_upload",
        await send("worker_upload", {
          method: "PUT",
          path: `${account}/workers/scripts/${worker}${strict ? BINDINGS_INHERIT_STRICT : ""}`,
          bearer: token,
          form,
        }),
        [200, 201],
      );
    } catch (error) {
      if (
        strict &&
        error instanceof Refused &&
        error.reason === "cloudflare_refused" &&
        error.detail?.codes?.includes(INHERIT_UNRESOLVED_CODE)
      ) {
        throw new Refused("database_binding_missing", error.detail);
      }
      throw error;
    }
  }

  /**
   * The database's id by its exact name, with the D1 token, or null when Cloudflare lists none of
   * that name (see the header, step 1 of the setup). The id is never logged or returned.
   */
  async function findDatabase(
    { accountId, token }: CloudflareCredentials,
    name: string,
  ): Promise<string | null> {
    const account = `/accounts/${accountId}`;
    const listAnswer = await sendD1("database_list", {
      method: "GET",
      path: `${account}/d1/database?name=${name}&per_page=${DATABASE_LIST_PAGE}`,
      bearer: token,
    });
    const listed = resultOf("database_list", listAnswer, [200]);
    if (
      !Array.isArray(listed) ||
      !listed.every((d) => isRecord(d) && typeof d.name === "string")
    ) {
      throw new Refused("unexpected_answer", {
        call: "database_list",
        status: listAnswer.status,
      });
    }
    // Only the exact name counts: a search can list names like it, each with its own id.
    const matches = (listed as Record<string, unknown>[]).filter(
      (d) => d.name === name,
    );
    if (
      matches.length > 1 ||
      (matches.length === 0 && listed.length >= DATABASE_LIST_PAGE)
    ) {
      throw new Refused("database_ambiguous", {
        call: "database_list",
        status: listAnswer.status,
      });
    }
    const [found] = matches;
    if (!found) return null;
    if (typeof found.uuid !== "string" || !DATABASE_ID.test(found.uuid)) {
      throw new Refused("unexpected_answer", {
        call: "database_list",
        status: listAnswer.status,
      });
    }
    return found.uuid;
  }

  /**
   * Step 1 of the setup: the database by its exact name, made with the location hint only when
   * Cloudflare lists none (see the header). The id is only for the placeholder's binding.
   */
  async function findOrCreateDatabase(
    name: string,
    dryRun: boolean,
  ): Promise<{ step: DatabaseStep; id: string | null }> {
    const d1 = await readCredentials(d1Credentials, "database");
    const found = await findDatabase(d1, name);
    if (found !== null) return { step: "found", id: found };
    if (dryRun) return { step: "would_create", id: null };

    const { accountId, token } = d1;
    const account = `/accounts/${accountId}`;
    const createAnswer = await sendD1("database_create", {
      method: "POST",
      path: `${account}/d1/database`,
      bearer: token,
      json: { name, primary_location_hint: STAGING_DATABASE_LOCATION },
    });
    const created = resultOf("database_create", createAnswer, [200, 201]);
    if (
      !isRecord(created) ||
      created.name !== name ||
      typeof created.uuid !== "string" ||
      !DATABASE_ID.test(created.uuid)
    ) {
      throw new Refused("unexpected_answer", {
        call: "database_create",
        status: createAnswer.status,
      });
    }
    return { step: "created", id: created.uuid };
  }

  /**
   * The setup's bucket step (ADR 0122): the bucket by its name, made with the location hint only
   * when Cloudflare has none of that name (see the header). Its name is all that is ever kept.
   */
  async function findOrCreateBucket(
    name: string,
    dryRun: boolean,
  ): Promise<BucketStep> {
    const { accountId, token } = await readCredentials(r2Credentials, "bucket");
    const account = `/accounts/${accountId}`;
    const getAnswer = await sendR2("bucket_get", {
      method: "GET",
      path: `${account}/r2/buckets/${name}`,
      bearer: token,
    });
    if (getAnswer.status !== 404) {
      const found = resultOf("bucket_get", getAnswer, [200]);
      if (!isRecord(found) || found.name !== name) {
        throw new Refused("unexpected_answer", {
          call: "bucket_get",
          status: getAnswer.status,
        });
      }
      return "found";
    }
    if (dryRun) return "would_create";
    const createAnswer = await sendR2("bucket_create", {
      method: "POST",
      path: `${account}/r2/buckets`,
      bearer: token,
      json: { name, locationHint: STAGING_BUCKET_LOCATION },
    });
    const created = resultOf("bucket_create", createAnswer, [200, 201]);
    if (!isRecord(created) || created.name !== name) {
      throw new Refused("unexpected_answer", {
        call: "bucket_create",
        status: createAnswer.status,
      });
    }
    return "created";
  }

  /**
   * The build's migrations on the project's staging database, before the upload (see the header):
   * the files the database has not recorded, in name order, each with its record, stopping at the
   * first that fails. Answers the names applied, in order.
   */
  async function applyMigrations(
    slug: string,
    migrations: readonly SiteFile[],
  ): Promise<string[]> {
    const name = stagingDatabaseName(slug);
    if (name === null) throw new Refused("database_missing");
    const d1 = await readCredentials(d1Credentials, "database");
    const id = await findDatabase(d1, name);
    if (id === null) throw new Refused("database_missing", { call: "database_list" });
    const path = `/accounts/${d1.accountId}/d1/database/${id}/query`;
    const query = async (call: CloudflareCall, sql: string) =>
      queryResults(
        call,
        await sendD1(call, { method: "POST", path, bearer: d1.token, json: { sql } }),
      );
    /** The names the table records; every other column and value is left unread. */
    const recorded = async (): Promise<Set<string>> => {
      const [listed] = await query("migrations_list", LIST_MIGRATIONS);
      const rows = listed?.results;
      if (!Array.isArray(rows) || !rows.every(isRecord)) {
        throw new Refused("unexpected_answer", { call: "migrations_list" });
      }
      return new Set(
        (rows as Record<string, unknown>[]).flatMap((row) =>
          typeof row.name === "string" ? [row.name] : [],
        ),
      );
    };

    await query("migrations_table", CREATE_MIGRATIONS_TABLE);
    let applied = await recorded();
    const done: string[] = [];
    for (const migration of migrations) {
      if (applied.has(migration.path)) continue;
      try {
        await query("migration_apply", migrationQuery(migration));
      } catch (error) {
        if (!isMigrationSqlError(error)) throw error;
        // Another deploy may have applied it at the same moment: its record is then there.
        applied = await recorded();
        if (applied.has(migration.path)) continue;
        throw new Refused("migration_failed", error.detail, migration.path);
      }
      done.push(migration.path);
    }
    return done;
  }

  /**
   * A deploy's refusal for a thrown `Refused`: a failed migration is the build's own (`file_set`),
   * every other one infrastructure. Anything but a refusal is a fault of this code: thrown again,
   * so the core records it as the target's error (`target_error`) instead of as Cloudflare's answer.
   */
  function deployRefusal(error: unknown): StagingRefusal {
    if (
      error instanceof Refused &&
      error.reason === "migration_failed" &&
      error.migration !== undefined
    ) {
      return {
        outcome: "refused",
        cause: "file_set",
        reason: error.reason,
        text: migrationFailedText(error.migration),
        ...(error.detail ? { detail: error.detail } : {}),
      };
    }
    const { reason, text, detail } = refusalOf(CLOUDFLARE_REFUSALS, error);
    return {
      outcome: "refused",
      cause: "infrastructure",
      reason,
      text,
      ...(detail ? { detail } : {}),
    };
  }

  /** Whether Cloudflare lists the Worker, read before the placeholder (see the header). */
  async function workerExists(
    { accountId, token }: CloudflareCredentials,
    worker: string,
  ): Promise<boolean> {
    const answer = await send("worker_list", {
      method: "GET",
      path: `/accounts/${accountId}/workers/scripts`,
      bearer: token,
    });
    const listed = resultOf("worker_list", answer, [200]);
    // Every entry must name its Worker: an answer that could hide one never reads as absent.
    if (
      !Array.isArray(listed) ||
      !listed.every((w) => isRecord(w) && typeof w.id === "string" && w.id !== "")
    ) {
      throw new Refused("unexpected_answer", {
        call: "worker_list",
        status: answer.status,
      });
    }
    return (listed as Record<string, unknown>[]).some((w) => w.id === worker);
  }

  /** The secrets path of the project's staging Worker, the only Worker it names (D-440). */
  async function secretsPath(worker: string): Promise<{ path: string; token: string }> {
    const { accountId, token } = await readCredentials(credentials, "staging");
    return { path: `/accounts/${accountId}/workers/scripts/${worker}/secrets`, token };
  }

  const checkRefusal = (reason: keyof typeof SETUP_REFUSALS): ProjectSetUp => ({
    outcome: "refused",
    step: "check",
    reason,
    text: SETUP_REFUSALS[reason],
  });
  const secretRefusal = (reason: keyof typeof SECRET_REFUSALS): TargetRefusal => ({
    outcome: "refused",
    reason,
    text: SECRET_REFUSALS[reason],
  });

  return {
    name: "cloudflare",
    async deploy({
      project,
      commitSha,
      archive,
      beforeWorkerUpload,
    }: {
      project: Project;
      commitSha: string;
      archive: Uint8Array;
      beforeWorkerUpload?: (worker: WorkerDeploy) => Promise<StagingRefusal | null>;
    }): Promise<StagingUpload> {
      const worker = stagingWorkerName(project.slug);
      if (worker === null) {
        return {
          outcome: "refused",
          cause: "infrastructure",
          reason: "bad_project",
          text: CLOUDFLARE_REFUSALS.bad_project,
        };
      }
      const set = readSiteFiles(archive, commitSha);
      if (!set.ok) {
        return {
          outcome: "refused",
          cause: set.cause,
          reason: set.reason,
          text: set.text,
        };
      }
      const code: WorkerDeploy | undefined = set.worker
        ? { requiredSecrets: [...set.worker.manifest.requiredSecrets] }
        : undefined;
      // The core's check before a Worker is uploaded (D-448, O-163): a refusal it returns is the
      // answer, before any credential is read, any migration applied or anything sent.
      if (code && beforeWorkerUpload) {
        const held = await beforeWorkerUpload(code);
        if (held) return held;
      }
      // The build's new migrations, before the upload (O-165). A build without one sends nothing
      // to D1 and reads no D1 credential.
      let migrationsApplied: string[] | undefined;
      if (set.worker && set.worker.migrations.length > 0) {
        try {
          migrationsApplied = await applyMigrations(
            project.slug,
            set.worker.migrations,
          );
        } catch (error) {
          return deployRefusal(error);
        }
      }
      // A build with a Worker carries the project's database over (O-160), and binds its bucket
      // when the project has object storage (ADR 0122); one without a Worker, no binding.
      const bindings: WorkerBinding[] = [];
      if (set.worker) {
        bindings.push(INHERITED_DATABASE_BINDING);
        if (project.objectStorage === true) {
          const bucket = stagingBucketName(project.slug);
          if (bucket === null) {
            return {
              outcome: "refused",
              cause: "infrastructure",
              reason: "bad_project",
              text: CLOUDFLARE_REFUSALS.bad_project,
            };
          }
          bindings.push(bucketBinding(bucket));
        }
      }
      try {
        await upload(
          await readCredentials(credentials, "staging"),
          worker,
          set.files,
          set.worker,
          bindings,
        );
      } catch (error) {
        return deployRefusal(error);
      }
      return {
        outcome: "deployed",
        files: set.files.length,
        ...(code ? { worker: code } : {}),
        ...(migrationsApplied ? { migrationsApplied } : {}),
      };
    },

    async setUp({
      slug,
      displayName,
      purpose,
      dryRun = false,
      objectStorage = false,
    }: ProjectSetUpRequest): Promise<ProjectSetUp> {
      const name = stagingDatabaseName(slug);
      if (name === null) return checkRefusal("bad_project");
      if (!isProjectDisplayName(displayName) || !isProjectPurpose(purpose)) {
        return checkRefusal("bad_placeholder");
      }
      let database: { step: DatabaseStep; id: string | null };
      try {
        database = await findOrCreateDatabase(name, dryRun);
      } catch (error) {
        return { ...refusalOf(SETUP_REFUSALS, error), step: "database" };
      }
      // The bucket has the database's name too, and only a project with storage has one.
      let bucket: BucketStep | undefined;
      if (objectStorage) {
        try {
          bucket = await findOrCreateBucket(name, dryRun);
        } catch (error) {
          return {
            ...refusalOf(SETUP_REFUSALS, error),
            step: "bucket",
            database: database.step,
          };
        }
      }
      const steps = { database: database.step, ...(bucket ? { bucket } : {}) };
      const outcome = dryRun ? "dry_run" : "set_up";
      try {
        // The Worker has the database's name, `<slug>-staging`.
        const staging = await readCredentials(credentials, "staging");
        if (await workerExists(staging, name)) {
          return { outcome, ...steps, placeholder: "kept" };
        }
        if (dryRun || database.id === null) {
          return { outcome, ...steps, placeholder: "would_upload" };
        }
        const { files, code } = placeholderBuild(displayName, purpose);
        await upload(staging, name, files, code, [
          { type: "d1", name: DATABASE_BINDING_NAME, database_id: database.id },
          ...(bucket ? [bucketBinding(name)] : []),
        ]);
      } catch (error) {
        return {
          ...refusalOf(SETUP_REFUSALS, error),
          step: "placeholder",
          ...steps,
        };
      }
      return { outcome, ...steps, placeholder: "uploaded" };
    },

    async putSecret(slug: string, name: string, value: string): Promise<SecretPut> {
      const worker = stagingWorkerName(slug);
      if (worker === null) return secretRefusal("bad_project");
      if (!isProductSecretName(name)) return secretRefusal("bad_secret_name");
      if (!isProductSecretValue(value)) return secretRefusal("bad_secret_value");
      try {
        const { path, token } = await secretsPath(worker);
        // Only `success` is read: the answer's `result` may echo the value, and is dropped.
        resultOf(
          "secret_put",
          await send("secret_put", {
            method: "PUT",
            path,
            bearer: token,
            json: { name, text: value, type: "secret_text" },
          }),
          [200, 201],
        );
      } catch (error) {
        return refusalOf(SECRET_REFUSALS, error);
      }
      return { outcome: "put", name };
    },

    async listSecretNames(slug: string): Promise<SecretNames> {
      const worker = stagingWorkerName(slug);
      if (worker === null) return secretRefusal("bad_project");
      let listed: unknown;
      try {
        const { path, token } = await secretsPath(worker);
        const answer = await send("secret_list", {
          method: "GET",
          path,
          bearer: token,
        });
        listed = resultOf("secret_list", answer, [200]);
        if (
          !Array.isArray(listed) ||
          !listed.every(
            (s) =>
              isRecord(s) && typeof s.name === "string" && typeof s.type === "string",
          )
        ) {
          throw new Refused("unexpected_answer", {
            call: "secret_list",
            status: answer.status,
          });
        }
      } catch (error) {
        return refusalOf(SECRET_REFUSALS, error);
      }
      // Names only, of secret bindings that follow the form's rule: the only names a build can
      // require (./deploy-manifest.ts). Any other field of the answer is never read.
      const names = (listed as { name: string; type: string }[])
        .filter((s) => SECRET_TYPES.includes(s.type) && isProductSecretName(s.name))
        .map((s) => s.name);
      return { outcome: "listed", names: [...new Set(names)].sort() };
    },
  };
}

/** The time one request to Cloudflare may take before it is abandoned. */
const REQUEST_TIMEOUT_MS = 120_000;
/** Cloudflare's answers here are small JSON documents. */
const MAX_ANSWER_BYTES = 1024 * 1024;

/**
 * The real HTTP port: Cloudflare's API with the bearer token, no redirect followed, a time limit and
 * a bounded answer read as JSON. Not used in tests.
 */
export function createCloudflareHttp(): CloudflareHttp {
  return {
    async send({ method, path, bearer, json, form }) {
      if (!path.startsWith("/")) throw new Error("a Cloudflare path must start with /");
      let body: string | FormData | undefined;
      const headers: Record<string, string> = {
        authorization: `Bearer ${bearer}`,
        "user-agent": "foreman-runner",
      };
      if (json !== undefined) {
        headers["content-type"] = "application/json";
        body = JSON.stringify(json);
      } else if (form !== undefined) {
        const data = new FormData();
        for (const part of form) {
          if ("filename" in part) {
            data.append(
              part.name,
              new Blob([part.value], { type: part.contentType }),
              part.filename,
            );
          } else data.append(part.name, part.value);
        }
        body = data;
      }
      const response = await fetch(`${CLOUDFLARE_API}${path}`, {
        method,
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const text = await boundedText(response, MAX_ANSWER_BYTES);
      let parsed: unknown = null;
      try {
        parsed = text === null ? null : (JSON.parse(text) as unknown);
      } catch {
        parsed = null;
      }
      return { status: response.status, body: parsed };
    },
  };
}

/** The answer's text, or null when it is longer than `maxBytes`. */
async function boundedText(
  response: Response,
  maxBytes: number,
): Promise<string | null> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const next = await reader?.read();
    if (!next || next.done) break;
    size += next.value.length;
    if (size > maxBytes) {
      await reader?.cancel();
      return null;
    }
    chunks.push(next.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

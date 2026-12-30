// Seam: the flow layer as data and as code (unit: repo guard, build plan M3.1). It keeps
// flows/windmill.yaml in step with the flow files and the composition module, and checks that a
// flow entry holds no rule: it is short, and it never names a contract state, a guard or a
// trigger kind's move, since those live in the contracts and the core (essentials 3 and 7). The
// import side of "no rule" is the lint rule in eslint/layer-boundary.mjs
// (test/import-boundaries.test.ts).
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { SECRET_PATHS, VALUE_NAMES } from "../../flows/lib/environment.ts";
import {
  FORM_SECRET_ARGS_SCOPE,
  READ_USAGE_SCOPE,
  READ_VARIABLES_SCOPE,
  WINDMILL_FOLDER,
  windmillVariablePath,
} from "../../flows/lib/windmill.ts";
import { VALUE_ARGUMENT } from "../../src/core/set-project-secret.ts";
import { PLATFORM_SECRETS } from "../../infra/kubernetes/platform.ts";
import { HOLD_RELEASE_REQUEST_FLOW_PATH } from "../../flows/lib/held-items.ts";
import { ANSWER_REQUEST_FLOW_PATH } from "../../flows/lib/answer-request.ts";
import { SMALL_TWEAK_LABELS } from "../../flows/lib/approval.ts";
import { SCAN_FLOW_PATH } from "../../flows/lib/scan.ts";
import { WEEKLY_MODEL_TEST_FLOW_PATH } from "../../flows/lib/model-eval.ts";
import { PLANNING_TOKEN_SHA256_PATH } from "../../src/api/auth.ts";
import {
  MACHINE_1_DIR,
  MACHINE_2_DIR,
  TASK_TYPES_FILE,
} from "../../src/adapters/contracts-file/load.ts";
import { BOT_FILES_DIR } from "../../src/adapters/contracts-file/bot-files.ts";
import { SUPABASE_CA_PATH } from "../../src/adapters/store-postgres/tls.ts";
import { runScope } from "../../src/adapters/windmill/client.ts";
import {
  PLAN_APPROVAL_FLOW_PATH,
  WINDMILL_PLAN_APPROVAL_TOKEN_PATH,
} from "../../src/adapters/windmill/plan-approval-flow.ts";
import {
  APP_WINDMILL_TOKEN_PATH,
  BUILD_FROM_CHAT_FLOW_PATH,
} from "../../src/adapters/windmill/app-flows.ts";
import {
  DEPLOY_STAGING_FLOW_PATH,
  INGEST_DELIVERY_FLOW_PATH,
  RECEIVER_FLOW_PATHS,
  RECEIVER_WINDMILL_TOKEN_PATH,
  REMOVE_BOOTSTRAP_ACCESS_FLOW_PATH,
} from "../../src/adapters/windmill/receiver-flows.ts";
import {
  RECORD_RUN_END_FLOW_PATH,
  RUN_WATCHER_FLOW_PATHS,
  RUN_WATCHER_WINDMILL_TOKEN_PATH,
} from "../../src/adapters/windmill/run-watcher-flows.ts";
import { APPROVAL_CHOICE_LABELS } from "../../src/core/approvals.ts";
import { GUARD_NAMES } from "../../src/core/guards/index.ts";
import { machine2 } from "../reconcile-fixture.ts";

interface Description {
  workspace_folder: string;
  bundle_files: string[];
  flows: {
    name: string;
    path: string;
    entry: string;
    trigger: string;
    job_token_scopes: string[];
    schedule?: { every_minutes: number; cron: string; timezone: string };
    form?: { name: string; description: string; password?: boolean }[];
    suspend?: {
      hide_cancel?: boolean;
      resume_form: Record<
        string,
        {
          type: string;
          required: boolean;
          enum?: string[];
          items?: unknown;
        }
      >;
    };
  }[];
  resources: {
    secrets: {
      path: string;
      read_by?: string;
      windmill_path?: string;
      written_by?: string;
    }[];
    values: { name: string; windmill_path?: string; written_by?: string }[];
    windmill_token?: unknown;
    github_apps?: unknown;
  };
}

const description = parse(readFileSync("flows/windmill.yaml", "utf8")) as Description;
const entryFiles = readdirSync("flows")
  .filter((name) => name.endsWith(".ts"))
  .map((name) => join("flows", name));

/**
 * The most lines a flow entry needs to compose, check the switches and call one entrypoint: 60,
 * and one more for the closing brace of the `main` declaration Windmill reads (O-121).
 */
const MAX_ENTRY_LINES = 61;

describe("flows/windmill.yaml (unit: repo guard, build plan M3.1)", () => {
  it("lists every flow entry once, each exporting `run` and `main`", async () => {
    expect(description.flows.map((f) => f.entry).sort()).toEqual(
      [...entryFiles].sort(),
    );
    for (const flow of description.flows) {
      expect(flow.path).toBe(`f/foreman/${flow.name}`);
      const url = pathToFileURL(resolve(flow.entry)).href;
      const module = (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
      expect(typeof module.run, flow.entry).toBe("function");
      expect(typeof module.main, flow.entry).toBe("function");
    }
  });

  it("bundles every repository file the flows read when they run, the database CA certificate included (O-117)", () => {
    const carried = (path: string) =>
      description.bundle_files.some((entry) =>
        entry.endsWith("/") ? path.startsWith(entry) : path === entry,
      );
    for (const path of [MACHINE_1_DIR, MACHINE_2_DIR, TASK_TYPES_FILE, BOT_FILES_DIR]) {
      expect(carried(path), path).toBe(true);
    }
    expect(carried(SUPABASE_CA_PATH)).toBe(true);
    for (const entry of description.bundle_files)
      expect(existsSync(entry), entry).toBe(true);
  });

  it("schedules only the reconcile flow, at the seeded reconcile_interval_minutes, the scan, the daily check and the weekly model test", () => {
    const scheduled = description.flows.filter((f) => f.trigger === "schedule");
    expect(scheduled.map((f) => f.name)).toEqual([
      "reconcile",
      "scan",
      "daily_check",
      "weekly_model_test",
    ]);
    const seed = /\('reconcile_interval_minutes', '(\d+)'/.exec(
      readFileSync("db/migrations/0001_factory_schema.sql", "utf8"),
    );
    const minutes = Number(seed?.[1]);
    expect(minutes).toBe(120);
    expect(scheduled[0]?.schedule).toEqual({
      every_minutes: minutes,
      cron: `0 0 */${minutes / 60} * * *`,
      timezone: "UTC",
    });
  });

  it("is one form: a decision of the three labels the core reads, the request's options, feedback (D-254) and the optional size call (D-278)", () => {
    const approval = description.flows.find((f) => f.name === "approval");
    expect(approval?.suspend?.hide_cancel).toBe(true);
    const form = approval?.suspend?.resume_form ?? {};
    expect(Object.keys(form)).toEqual([
      "decision",
      "options",
      "feedback",
      "small_tweak",
    ]);
    // D-278: Didi's optional size call, a choice so that skipping it is not read as "No".
    expect(form.small_tweak).toEqual({
      type: "string",
      required: false,
      enum: ["Yes, a small tweak", "No, not a small tweak"],
    });
    expect(form.decision).toEqual({
      type: "string",
      required: true,
      enum: Object.keys(APPROVAL_CHOICE_LABELS),
    });
    // A multi-select whose choices are filled per request, never fixed in the file.
    expect(form.options).toEqual({
      type: "array",
      required: false,
      items: { type: "string", enum: [] },
    });
    expect(form.feedback).toEqual({ type: "string", required: false });
  });

  it("lists exactly the secrets and values the composition module reads", () => {
    expect(description.resources.secrets.map((s) => s.path).sort()).toEqual(
      Object.values(SECRET_PATHS).sort(),
    );
    expect(description.resources.values.map((v) => v.name).sort()).toEqual(
      Object.values(VALUE_NAMES).sort(),
    );
  });

  it("keeps no Windmill copy of a secret only a service reads (D-351)", () => {
    expect(description.resources.secrets.filter((s) => s.read_by)).toEqual([]);
    const listed = JSON.stringify(description.resources);
    for (const path of [
      PLANNING_TOKEN_SHA256_PATH,
      WINDMILL_PLAN_APPROVAL_TOKEN_PATH,
      RECEIVER_WINDMILL_TOKEN_PATH,
      RUN_WATCHER_WINDMILL_TOKEN_PATH,
      APP_WINDMILL_TOKEN_PATH,
    ]) {
      expect(listed, path).not.toContain(path);
    }
  });

  it("gives a Windmill path, in the flows' folder, only to the three values the runner-token job writes, the three Didi stores for the database login and the staging deploy, the D1 and R2 tokens, and the GitHub Apps' keys and ids (D-352, D-368, D-370, D-445, O-110, O-116, O-125, O-160, ADR 0122)", () => {
    const withPath = [
      ...description.resources.secrets.map((s) => [s.path, s.windmill_path]),
      ...description.resources.values.map((v) => [v.name, v.windmill_path]),
    ].filter(([, windmillPath]) => windmillPath !== undefined);
    expect(Object.fromEntries(withPath)).toEqual({
      [SECRET_PATHS.database]: `f/foreman/${SECRET_PATHS.database}`,
      [SECRET_PATHS.clusterToken]: `f/foreman/${SECRET_PATHS.clusterToken}`,
      [VALUE_NAMES.clusterEndpoint]: `f/foreman/${VALUE_NAMES.clusterEndpoint}`,
      [VALUE_NAMES.clusterCaCertificate]: `f/foreman/${VALUE_NAMES.clusterCaCertificate}`,
      [SECRET_PATHS.stagingDeployToken]: `f/foreman/${SECRET_PATHS.stagingDeployToken}`,
      [SECRET_PATHS.cloudflareAccountId]: `f/foreman/${SECRET_PATHS.cloudflareAccountId}`,
      [SECRET_PATHS.d1Token]: `f/foreman/${SECRET_PATHS.d1Token}`,
      [SECRET_PATHS.r2Token]: `f/foreman/${SECRET_PATHS.r2Token}`,
      ...Object.fromEntries(
        [
          SECRET_PATHS.runnerAppPrivateKey,
          SECRET_PATHS.developerAppPrivateKey,
          SECRET_PATHS.designerAppPrivateKey,
          SECRET_PATHS.qaAppPrivateKey,
          VALUE_NAMES.runnerAppId,
          VALUE_NAMES.developerAppId,
          VALUE_NAMES.designerAppId,
          VALUE_NAMES.qaAppId,
          VALUE_NAMES.runnerAppInstallationId,
          SECRET_PATHS.evalDeepinfraKey,
          SECRET_PATHS.evalAnthropicKey,
          SECRET_PATHS.ntfyTopic,
          // Didi made it on 2026-12-28; it can only read (D-649).
          SECRET_PATHS.digitalOceanReadToken,
        ].map((path) => [path, `f/foreman/${path}`]),
      ),
    });
  });

  it("names the R2 token's one permission, that only a setup with object storage reads it, and its Windmill path (ADR 0122)", () => {
    const token = description.resources.secrets.find(
      (s) => s.path === SECRET_PATHS.r2Token,
    ) as { holds?: string; written_by?: string; windmill_path?: string } | undefined;
    expect(SECRET_PATHS.r2Token).toBe("platform/cloudflare/r2-token");
    expect(token?.windmill_path).toBe("f/foreman/platform/cloudflare/r2-token");
    expect(token?.holds).toMatch(
      /Workers R2 Storage Edit only, read only to set up the staging bucket of a project that asks for object storage/,
    );
    expect(token?.written_by).toMatch(/Didi, by hand \(ADR 0122\)/);
  });

  it("names the D1 token's one permission, that only a project's setup and a deploy's migrations read it, and its Windmill path (D-445, O-160, O-165)", () => {
    const token = description.resources.secrets.find(
      (s) => s.path === SECRET_PATHS.d1Token,
    ) as { holds?: string; written_by?: string; windmill_path?: string } | undefined;
    expect(SECRET_PATHS.d1Token).toBe("platform/cloudflare/d1-token");
    expect(token?.windmill_path).toBe("f/foreman/platform/cloudflare/d1-token");
    expect(token?.holds).toMatch(
      /D1 Edit only, read only to set a project's staging database up and to apply its migrations at a staging deploy/,
    );
    expect(token?.written_by).toMatch(/Didi, by hand \(2026-11-20, D-445\)/);
  });

  it("names the staging deploy token's one permission and where Didi puts it (D-353, O-116)", () => {
    const token = description.resources.secrets.find(
      (s) => s.path === SECRET_PATHS.stagingDeployToken,
    ) as { holds?: string; written_by?: string } | undefined;
    expect(token?.holds).toMatch(/Workers Scripts Edit on the account only/);
    expect(token?.written_by).toMatch(/runbook step 16/);
    const runbook = readFileSync("docs/runbooks/first-hosting.md", "utf8");
    expect(runbook).toContain("## 16. The staging deploy token (new-credentials gate)");
    expect(runbook).toContain(`\`f/foreman/${SECRET_PATHS.stagingDeployToken}\``);
    expect(runbook).toContain(`\`f/foreman/${SECRET_PATHS.cloudflareAccountId}\``);
  });

  it("lists every secret as a secret variable and every value as a plain variable, never a resource (D-370)", () => {
    const yaml = readFileSync("flows/windmill.yaml", "utf8");
    expect(yaml).toContain(
      "Every secret here is a Windmill secret variable, which Windmill encrypts with the workspace's",
    );
    expect(yaml).not.toMatch(/foreman_text|"content"|resource type/);
    const runbook = readFileSync("docs/runbooks/first-hosting.md", "utf8");
    const step = (n: string) =>
      runbook.slice(
        runbook.indexOf(`## ${n}. `),
        runbook.indexOf("\n## ", runbook.indexOf(`## ${n}. `) + 1),
      );
    // The database login (step 15) and the staging pair (step 16) are secret variables there.
    expect(step("15")).toContain(
      `stored in Windmill as a secret variable at \`f/foreman/${SECRET_PATHS.database}\``,
    );
    expect(step("16")).toContain(
      "add two secret variables, each holding the value itself",
    );
    // ("resource" is left only in Cloudflare's own form: resource Workers Scripts.)
    expect(step("16")).not.toMatch(
      /foreman_text|"content"|two resources|both resources/,
    );
  });

  it("names the GitHub Apps' keys as secret variables and their ids as plain variables beside them, both read by the composition (D-368, D-370, O-125)", () => {
    const roles = ["runner", "developer", "designer", "qa"];
    const apps = {
      secrets: description.resources.secrets.filter((s) =>
        s.path.startsWith("platform/github/"),
      ),
      values: description.resources.values.filter((v) =>
        v.name.startsWith("platform/github/"),
      ),
    };
    // No separate list any more: the composition reads them (O-125).
    expect(description.resources.github_apps).toBeUndefined();
    expect(apps.secrets.map((s) => [s.path, s.windmill_path])).toEqual(
      roles.map((role) => [
        `platform/github/${role}-app-private-key`,
        `f/foreman/platform/github/${role}-app-private-key`,
      ]),
    );
    expect(apps.values.map((v) => [v.name, v.windmill_path])).toEqual([
      ...roles.map((role) => [
        `platform/github/${role}-app-id`,
        `f/foreman/platform/github/${role}-app-id`,
      ]),
      [
        "platform/github/runner-app-installation-id",
        "f/foreman/platform/github/runner-app-installation-id",
      ],
    ]);
    // Didi's, so the deploy never writes one (scripts/windmill-bundle.ts).
    for (const entry of [...apps.secrets, ...apps.values])
      expect(entry.written_by).toBe("Didi, by hand (first-hosting runbook step 15)");
    expect(apps.secrets.map((s) => s.path)).toEqual([
      SECRET_PATHS.runnerAppPrivateKey,
      SECRET_PATHS.developerAppPrivateKey,
      SECRET_PATHS.designerAppPrivateKey,
      SECRET_PATHS.qaAppPrivateKey,
    ]);
    expect(apps.values.map((v) => v.name)).toEqual([
      VALUE_NAMES.runnerAppId,
      VALUE_NAMES.developerAppId,
      VALUE_NAMES.designerAppId,
      VALUE_NAMES.qaAppId,
      VALUE_NAMES.runnerAppInstallationId,
    ]);
    // Step 15 names each path: the keys as secret variables, the ids beside them as plain ones.
    const runbook = readFileSync("docs/runbooks/first-hosting.md", "utf8");
    const line = runbook
      .split("\n")
      .find((l) =>
        l.startsWith("- The four GitHub Apps' private keys and ids (D-368, D-370)"),
      );
    for (const entry of [...apps.secrets, ...apps.values])
      expect(line, entry.windmill_path).toContain(`\`${entry.windmill_path ?? ""}\``);
    expect(line).toMatch(/paste the PEM into its Windmill secret variable/);
    expect(line).toMatch(/as plain variables, since they are not secret/);
    // And what reads them now (O-125).
    expect(line).toMatch(/only when a flow mints that App's first token \(O-125\)/);
    expect(line).not.toMatch(/No flow reads these yet/);
  });
});

describe("each entry's main, as Windmill reads it (unit: repo guard, O-121)", () => {
  // Windmill reads a script's arguments only from a `main` function declaration (its source,
  // version 1.865.0, windmill-parser-ts): `export const main = (input) => ...` gets none, so
  // `input` would be undefined. A service starts an entry with `{"input": {...}}` (`entryArgs` in
  // src/adapters/windmill/client.ts), so the one parameter must be called `input`. Didi's own
  // forms, started from their page, take one plain field per value instead (D-376): Windmill
  // reads a type imported from another file as a resource picker, one box for the whole input
  // (O-121), but shows a `string` or `boolean` parameter as its own box.
  const DIDI_FORMS: Record<string, [name: string, type: string, optional: boolean][]> =
    {
      // O-161: the personal-data box is ticked by default (D-435); ADR 0122: the object storage
      // box is unticked by default.
      "f/foreman/new_project": [
        ["slug", "string", false],
        ["displayName", "string", false],
        ["purpose", "string", false],
        ["collectsPersonalData", "boolean", true],
        ["objectStorage", "boolean", true],
      ],
      "f/foreman/cancel_item": [
        ["nodeId", "DynSelect_cancellableItems", false],
        ["reason", "string", false],
        ["askCouncil", "boolean", true],
      ],
      // O-163: the deploy sends this form's schema, which marks `value` a password field.
      "f/foreman/set_project_secret": [
        ["project", "string", false],
        ["name", "string", false],
        ["value", "string", false],
      ],
      [HOLD_RELEASE_REQUEST_FLOW_PATH]: [["nodeId", "string", false]],
      // D-383: the answers' item type written out in the entry, so Windmill can read it (O-121).
      "f/foreman/submit_plan": [
        ["projectSlug", "string", false],
        ["title", "string", false],
        ["plan", "string", false],
        ["productDirection", "string", false],
        ["needsDidi", '"yes" | "no" | "unsure"', false],
        ["needsDidiReason", "string", false],
        ["answers", "{ question: string; answer: string }[]", true],
        ["ideaId", "string", true],
      ],
      // D-501: the approval page's own fields; its two choices are written out as unions. D-511:
      // the request is picked from a list of Didi's open requests. D-534: the options from a list
      // of that request's own.
      [ANSWER_REQUEST_FLOW_PATH]: [
        ["gateRequestId", "DynSelect_openRequests", false],
        ["decision", '"Approve" | "Request changes" | "Reject"', false],
        ["options", "DynMultiselect_requestOptions", true],
        ["feedback", "string", true],
        ["smallTweak", '"" | "Yes, a small tweak" | "No, not a small tweak"', true],
      ],
    };
  const mainOf = (file: string) => {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.ES2022,
      true,
    );
    const declarations = source.statements.filter(
      (s): s is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(s) && s.name?.text === "main",
    );
    const asVariable = source.statements.some(
      (s) =>
        ts.isVariableStatement(s) &&
        s.declarationList.declarations.some(
          (d) => ts.isIdentifier(d.name) && d.name.text === "main",
        ),
    );
    const main = declarations[0];
    const kinds = (main?.modifiers ?? []).map((m) => m.kind);
    return {
      declarations: declarations.length,
      asVariable,
      exported: kinds.includes(ts.SyntaxKind.ExportKeyword),
      async: kinds.includes(ts.SyntaxKind.AsyncKeyword),
      body: main?.body !== undefined,
      params: (main?.parameters ?? []).map((p) =>
        ts.isIdentifier(p.name) ? p.name.text : "<pattern>",
      ),
      fields: (main?.parameters ?? []).map((p): [string, string, boolean] => [
        ts.isIdentifier(p.name) ? p.name.text : "<pattern>",
        p.type?.getText(source) ?? "<none>",
        p.initializer !== undefined || p.questionToken !== undefined,
      ]),
    };
  };

  it.each(description.flows.map((flow) => [flow.name, flow.entry, flow.path] as const))(
    "%s declares `export async function main`, with `input` as its one parameter or none, or Didi's form's fields",
    (_name, entry, path) => {
      const main = mainOf(entry);
      expect(main).toMatchObject({
        declarations: 1,
        asVariable: false,
        exported: true,
        async: true,
        body: true,
      });
      const form = DIDI_FORMS[path];
      if (form) expect(main.fields).toEqual(form);
      else expect([[], ["input"]]).toContainEqual(main.params);
    },
  );

  it("exports, for each list a form's field is typed as, the type and the function that fills it (D-511, D-519, D-534)", () => {
    // Windmill's parser reads a parameter typed `DynSelect_<name>` as a list to pick one row from,
    // and `DynMultiselect_<name>` as one to pick several from, and its form runs the exported
    // function `<name>` of the same script to fill it (its source, dynamic select). The function's
    // parameters get the form's values of the fields they are named after, so each one must name
    // another of the form's fields.
    const lists = description.flows.flatMap((flow) => {
      const { fields } = mainOf(flow.entry);
      return fields
        .map(([, type]) => /^(DynSelect|DynMultiselect)_(\w+)$/.exec(type))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => ({
          entry: flow.entry,
          kind: m[1] as string,
          name: m[2] as string,
          fieldNames: fields.map(([field]) => field),
        }));
    });
    expect(lists.map(({ entry, kind, name }) => [entry, kind, name])).toEqual([
      ["flows/cancel-item.ts", "DynSelect", "cancellableItems"],
      ["flows/answer-request.ts", "DynSelect", "openRequests"],
      ["flows/answer-request.ts", "DynMultiselect", "requestOptions"],
    ]);
    const read = new Map<string, string[]>();
    for (const { entry, kind, name, fieldNames } of lists) {
      const source = ts.createSourceFile(
        entry,
        readFileSync(entry, "utf8"),
        ts.ScriptTarget.ES2022,
        true,
      );
      const exported = (s: ts.Statement) =>
        (ts.canHaveModifiers(s) ? ts.getModifiers(s) : undefined)?.some(
          (m) => m.kind === ts.SyntaxKind.ExportKeyword,
        ) ?? false;
      const alias = source.statements.find(
        (s): s is ts.TypeAliasDeclaration =>
          ts.isTypeAliasDeclaration(s) && s.name.text === `${kind}_${name}`,
      );
      expect(alias && exported(alias), entry).toBe(true);
      expect(alias?.type.getText(source)).toBe(
        kind === "DynSelect" ? "string" : "string[]",
      );
      const fill = source.statements.find(
        (s): s is ts.FunctionDeclaration =>
          ts.isFunctionDeclaration(s) && s.name?.text === name,
      );
      expect(fill && exported(fill), entry).toBe(true);
      const parameters = (fill?.parameters ?? []).map((p) => p.name.getText(source));
      for (const parameter of parameters) {
        expect(fieldNames, `${entry} ${name}`).toContain(parameter);
      }
      read.set(name, parameters);
    }
    // The two request lists read nothing; the Options list reads the chosen request.
    expect(Object.fromEntries(read)).toEqual({
      cancellableItems: [],
      openRequests: [],
      requestOptions: ["gateRequestId"],
    });
  });

  it("names Didi's six forms, each a called entry no service or schedule starts (D-376, D-383, O-163, D-501)", () => {
    const started: string[] = [
      PLAN_APPROVAL_FLOW_PATH,
      ...RECEIVER_FLOW_PATHS,
      ...RUN_WATCHER_FLOW_PATHS,
    ];
    for (const path of Object.keys(DIDI_FORMS)) {
      const flow = description.flows.find((f) => f.path === path);
      expect(flow?.trigger, path).toBe("called");
      expect(started, path).not.toContain(path);
    }
  });

  it("takes `input` on every entry a service starts and none on a schedule", () => {
    const started = [
      PLAN_APPROVAL_FLOW_PATH,
      ...RECEIVER_FLOW_PATHS,
      ...RUN_WATCHER_FLOW_PATHS,
    ];
    for (const flow of description.flows) {
      const params = mainOf(flow.entry).params;
      if (started.includes(flow.path)) expect(params, flow.name).toEqual(["input"]);
      if (flow.trigger === "schedule") expect(params, flow.name).toEqual([]);
    }
  });

  it("the check catches the arrow form Windmill does not read", () => {
    const dir = mkdtempSync(join(tmpdir(), "entry-"));
    const file = join(dir, "entry.ts");
    writeFileSync(
      file,
      "export const main = (input: unknown) => Promise.resolve(input);\n",
    );
    expect(mainOf(file)).toMatchObject({ declarations: 0, asVariable: true });
    writeFileSync(file, "export function main(args: unknown) { return args; }\n");
    expect(mainOf(file)).toMatchObject({ async: false, params: ["args"] });
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("each entry's job token scopes (unit: repo guard, D-371, O-121)", () => {
  it("caps every entry to reading the folder's variables, and adds the usage read on the reconcile flow only and the password field's variables on the Set project secret form only", () => {
    expect(description.workspace_folder).toBe(WINDMILL_FOLDER);
    for (const flow of description.flows) {
      expect(flow.job_token_scopes, flow.name).toEqual(
        flow.name === "reconcile"
          ? [READ_VARIABLES_SCOPE, READ_USAGE_SCOPE]
          : flow.name === "set_project_secret"
            ? [READ_VARIABLES_SCOPE, FORM_SECRET_ARGS_SCOPE]
            : [READ_VARIABLES_SCOPE],
      );
    }
  });

  it("reads the execution count only in the reconcile flow, so only it needs the usage read", () => {
    const flowFiles = [
      ...entryFiles,
      ...readdirSync("flows/lib")
        .filter((name) => name.endsWith(".ts"))
        .map((name) => join("flows/lib", name)),
    ];
    const readers = flowFiles
      .filter((file) => readFileSync(file, "utf8").includes("executionsThisMonth"))
      .sort();
    expect(readers).toEqual([
      "flows/lib/compose.ts",
      "flows/lib/environment.ts",
      "flows/lib/execution-count.ts",
      "flows/lib/windmill.ts",
    ]);
    expect(
      flowFiles.filter((file) =>
        readFileSync(file, "utf8").includes("/execution-count.ts"),
      ),
    ).toEqual(["flows/reconcile.ts"]);
  });

  it("reads every secret and value at the Windmill path the file gives it (D-370)", () => {
    const named = [
      ...description.resources.secrets.map((s) => [s.path, s.windmill_path]),
      ...description.resources.values.map((v) => [v.name, v.windmill_path]),
    ] as [string, string | undefined][];
    expect(named.length).toBeGreaterThan(0);
    for (const [path, windmillPath] of named) {
      // Without a `windmill_path`, the variable is at the folder followed by its name.
      expect(windmillVariablePath(path), path).toBe(
        windmillPath ?? `${WINDMILL_FOLDER}/${path}`,
      );
    }
  });

  it("needs no Windmill token of its own for the execution count", () => {
    expect(description.resources.windmill_token).toBeUndefined();
    const runbook = readFileSync("docs/runbooks/first-hosting.md", "utf8");
    expect(runbook).not.toMatch(/token that can list the workspace's jobs/);
  });
});

describe("the plan-approval flow (unit: repo guard, D-273)", () => {
  it("is a called flow at the path the state API's port starts", () => {
    const flow = description.flows.find((f) => f.name === "plan_approval");
    expect(flow?.path).toBe(PLAN_APPROVAL_FLOW_PATH);
    expect(flow?.trigger).toBe("called");
    expect(flow?.entry).toBe("flows/plan-approval.ts");
  });
});

describe("the flow the run watcher starts (unit: repo guard, D-330, O-102)", () => {
  it("is the called run-end flow, at the path the watcher's port starts, and nothing else", () => {
    expect(RUN_WATCHER_FLOW_PATHS).toEqual([RECORD_RUN_END_FLOW_PATH]);
    const flow = description.flows.find((f) => f.path === RECORD_RUN_END_FLOW_PATH);
    expect(flow?.name).toBe("record_run_end");
    expect(flow?.trigger).toBe("called");
    expect(flow?.entry).toBe("flows/record-run-end.ts");
  });
});

describe("the flows the GitHub receiver starts (unit: repo guard, D-291, O-114, O-116, D-381, O-128)", () => {
  it("are the called ingest, staging deploy and access removal flows, at the paths the receiver's ports start, and nothing else", () => {
    expect(RECEIVER_FLOW_PATHS).toEqual([
      INGEST_DELIVERY_FLOW_PATH,
      DEPLOY_STAGING_FLOW_PATH,
      REMOVE_BOOTSTRAP_ACCESS_FLOW_PATH,
    ]);
    // The staging flow `deployment_status` started is gone with its start (D-356).
    expect(description.flows.map((f) => f.name)).not.toContain("verify_staging");
    for (const path of RECEIVER_FLOW_PATHS) {
      const flow = description.flows.find((f) => f.path === path);
      expect(flow?.trigger, path).toBe("called");
      expect(flow?.job_token_scopes, path).toEqual([READ_VARIABLES_SCOPE]);
    }
    expect(
      RECEIVER_FLOW_PATHS.map(
        (path) => description.flows.find((f) => f.path === path)?.entry,
      ),
    ).toEqual([
      "flows/ingest-delivery.ts",
      "flows/deploy-staging.ts",
      "flows/remove-bootstrap-access.ts",
    ]);
  });

  it("no longer starts option capture or the advance: the ingest flow takes both in its own run, and the two flows stay for a start by hand (O-128)", () => {
    for (const name of ["option_capture", "advance_item"]) {
      const flow = description.flows.find((f) => f.name === name);
      expect(flow?.trigger, name).toBe("called");
      expect(RECEIVER_FLOW_PATHS, name).not.toContain(flow?.path);
    }
    const ingest = readFileSync("flows/lib/ingest-delivery.ts", "utf8");
    expect(ingest).toContain("optionCapturePass(deps, [nodeId])");
    expect(ingest).toContain("advanceItem(deps, nodeId)");
  });

  it("names CI's screens bundle as what option capture reads, and no option page bundle (ADR 0120 slice 6c, D-552)", () => {
    const yaml = readFileSync("flows/windmill.yaml", "utf8");
    expect(yaml).toContain("CI's `screens` bundle");
    expect(yaml).toContain("CI's screens bundle");
    expect(yaml).not.toMatch(/options[`']? bundle|head-options/);
  });

  it("the first-hosting runbook creates each token with exactly its flows' run scopes", () => {
    const runbook = readFileSync("docs/runbooks/first-hosting.md", "utf8");
    const scopes = (text: string) =>
      [...text.matchAll(/`(jobs:run:scripts:[^`]+)`/g)].map((m) => m[1]);
    // One line per token: each names the cluster Secret it goes into and its scopes, and nothing
    // more. The token lives only there and in its `platform` environment secret (D-351).
    const lineFor = (secret: string) =>
      runbook
        .split("\n")
        .find((line) => line.includes(`\`${secret}\``) && line.includes("jobs:run:"));
    expect(scopes(lineFor(PLATFORM_SECRETS.stateApiWindmillToken.name) ?? "")).toEqual([
      runScope(PLAN_APPROVAL_FLOW_PATH),
    ]);
    expect(scopes(lineFor(PLATFORM_SECRETS.receiverWindmillToken.name) ?? "")).toEqual(
      RECEIVER_FLOW_PATHS.map(runScope),
    );
    expect(
      scopes(lineFor(PLATFORM_SECRETS.runWatcherWindmillToken.name) ?? ""),
    ).toEqual(RUN_WATCHER_FLOW_PATHS.map(runScope));
  });
});

describe("the daily check flow (unit: repo guard, M4.4, O-91)", () => {
  it("runs once a day, so it stays within the free plan's run budget (D-164)", () => {
    const flow = description.flows.find((f) => f.name === "daily_check");
    expect(flow?.path).toBe("f/foreman/daily_check");
    expect(flow?.entry).toBe("flows/daily-check.ts");
    expect(flow?.trigger).toBe("schedule");
    expect(flow?.schedule).toEqual({
      every_minutes: 24 * 60,
      cron: "0 0 6 * * *",
      // Didi's own morning, daylight saving included (D-297).
      timezone: "America/Toronto",
    });
    // Reconcile every 2 hours (about 360 runs in a 30-day month) plus one daily check (30), one
    // daily scan (30, O-92) and the weekly model test's daily read (30, O-156) leaves most of the
    // 1,000 for event-triggered runs and the nightly backup (D-164).
    const monthly = description.flows
      .filter((f) => f.schedule)
      .reduce((sum, f) => sum + (30 * 24 * 60) / (f.schedule?.every_minutes ?? 1), 0);
    expect(monthly).toBe(360 + 30 + 30 + 30);
  });
});

describe("the scan flow (unit: repo guard, D-299, D-300, O-92)", () => {
  it("runs once a day in Didi's time zone, an hour before the daily check", () => {
    const flow = description.flows.find((f) => f.name === "scan");
    expect(flow?.path).toBe(SCAN_FLOW_PATH);
    expect(flow?.entry).toBe("flows/scan.ts");
    expect(flow?.trigger).toBe("schedule");
    expect(flow?.schedule).toEqual({
      every_minutes: 24 * 60,
      cron: "0 0 5 * * *",
      timezone: "America/Toronto",
    });
    const check = description.flows.find((f) => f.name === "daily_check");
    const hour = (cron: string | undefined) => Number(cron?.split(" ")[2]);
    expect(check?.schedule).toMatchObject({ timezone: "America/Toronto" });
    expect(hour(flow?.schedule?.cron)).toBeLessThan(hour(check?.schedule?.cron));
  });
});

describe("the weekly model test flow (unit: repo guard, D-432, D-433, O-156)", () => {
  const flow = description.flows.find((f) => f.name === "weekly_model_test");

  it("runs once a day at a quiet odd minute in UTC, outside 9 am to noon US Eastern, before the daily check", () => {
    expect(flow?.path).toBe(WEEKLY_MODEL_TEST_FLOW_PATH);
    expect(flow?.entry).toBe("flows/weekly-model-test.ts");
    expect(flow?.trigger).toBe("schedule");
    expect(flow?.job_token_scopes).toEqual([READ_VARIABLES_SCOPE]);
    expect(flow?.schedule).toEqual({
      every_minutes: 24 * 60,
      cron: "0 17 7 * * *",
      timezone: "UTC",
    });
    const [, minute, hour] = (flow?.schedule?.cron ?? "").split(" ").map(Number);
    expect(minute === 0 || minute === 30).toBe(false);
    // 9 am to noon US Eastern is 13:00 to 17:00 UTC, daylight saving included.
    expect((hour as number) >= 13 && (hour as number) < 17).toBe(false);
    // Before the daily check at 06:00 Toronto (10:00 or 11:00 UTC).
    expect(hour as number).toBeLessThan(10);
  });

  it("reads its two keys at their own paths under the flows' folder, which its scope covers (D-433)", () => {
    for (const path of [SECRET_PATHS.evalDeepinfraKey, SECRET_PATHS.evalAnthropicKey]) {
      expect(windmillVariablePath(path)).toMatch(/^f\/foreman\/eval\/models\/[a-z]+$/);
      expect(windmillVariablePath(path).startsWith(`${WINDMILL_FOLDER}/`)).toBe(true);
      const secret = description.resources.secrets.find((s) => s.path === path);
      expect(secret?.written_by).toMatch(/runbook step 17/);
    }
    expect(READ_VARIABLES_SCOPE).toBe(`variables:read:${WINDMILL_FOLDER}/*`);
    const runbook = readFileSync("docs/runbooks/first-hosting.md", "utf8");
    expect(runbook).toContain("## 17. The weekly model test (D-433)");
    expect(runbook).toContain("`f/foreman/eval/models/deepinfra`");
    expect(runbook).toContain("`f/foreman/eval/models/anthropic`");
  });

  it("carries the cases in its bundle, so it sizes the Job from the set it names", () => {
    expect(description.bundle_files).toContain("eval/cases/");
  });
});

describe("the fresh release request flow (unit: repo guard, D-272)", () => {
  it("is a called flow at the path each held-items entry names, never on a schedule", () => {
    const flow = description.flows.find((f) => f.name === "hold_release_request");
    expect(flow?.path).toBe(HOLD_RELEASE_REQUEST_FLOW_PATH);
    expect(flow?.trigger).toBe("called");
    expect(flow?.entry).toBe("flows/hold-release-request.ts");
    expect(flow?.schedule).toBeUndefined();
  });
});

describe("Didi's cancel flow (unit: repo guard, D-308, O-97)", () => {
  it("is a called flow, never on a schedule", () => {
    const flow = description.flows.find((f) => f.name === "cancel_item");
    expect(flow?.path).toBe("f/foreman/cancel_item");
    expect(flow?.trigger).toBe("called");
    expect(flow?.entry).toBe("flows/cancel-item.ts");
    expect(flow?.schedule).toBeUndefined();
  });
});

describe("Didi's New project form (unit: repo guard, D-434, O-161)", () => {
  it("is a called flow, never on a schedule, with the folder's read scope only, that no service's Windmill token can start", () => {
    const flow = description.flows.find((f) => f.name === "new_project");
    expect(flow?.path).toBe("f/foreman/new_project");
    expect(flow?.trigger).toBe("called");
    expect(flow?.entry).toBe("flows/new-project.ts");
    expect(flow?.schedule).toBeUndefined();
    expect(flow?.job_token_scopes).toEqual([READ_VARIABLES_SCOPE]);
    expect([
      PLAN_APPROVAL_FLOW_PATH,
      ...RECEIVER_FLOW_PATHS,
      ...RUN_WATCHER_FLOW_PATHS,
    ]).not.toContain(flow?.path);
  });

  it("keeps the retired register-project form as an entry with no box, so each deploy replaces the old script", () => {
    const flow = description.flows.find((f) => f.name === "register_project");
    expect(flow?.path).toBe("f/foreman/register_project");
    expect(flow?.trigger).toBe("called");
    expect(flow?.entry).toBe("flows/register-project.ts");
    expect(flow?.job_token_scopes).toEqual([READ_VARIABLES_SCOPE]);
    expect(readFileSync("flows/register-project.ts", "utf8")).toMatch(
      /export async function main\(\): Promise<RegisterProjectRetired>/,
    );
    // The deploy never deletes a script, which is why the entry stays.
    expect(readFileSync(".github/scripts/windmill-deploy.sh", "utf8")).toMatch(
      /Nothing is ever deleted\./,
    );
  });
});

describe("Didi's Set project secret form (unit: repo guard, D-440, O-163)", () => {
  const flow = description.flows.find((f) => f.name === "set_project_secret");

  it("is a called flow, never on a schedule, that no service's Windmill token can start, with the one extra scope on the user's short-lived variables", () => {
    expect(flow?.path).toBe("f/foreman/set_project_secret");
    expect(flow?.trigger).toBe("called");
    expect(flow?.entry).toBe("flows/set-project-secret.ts");
    expect(flow?.schedule).toBeUndefined();
    expect(flow?.job_token_scopes).toEqual([
      READ_VARIABLES_SCOPE,
      FORM_SECRET_ARGS_SCOPE,
    ]);
    // The user is left for the deploy to put in: no username is committed.
    expect(FORM_SECRET_ARGS_SCOPE).toBe(
      "variables:write:u/{WINDMILL_FORM_USERNAME}/secret_arg/*",
    );
    expect([
      PLAN_APPROVAL_FLOW_PATH,
      ...RECEIVER_FLOW_PATHS,
      ...RUN_WATCHER_FLOW_PATHS,
    ]).not.toContain(flow?.path);
  });

  it("gives its form as `main`'s three fields in order, the value the one password field, and no other entry gives a form", () => {
    expect(flow?.form?.map((f) => f.name)).toEqual(["project", "name", VALUE_ARGUMENT]);
    expect(flow?.form?.filter((f) => f.password === true).map((f) => f.name)).toEqual([
      VALUE_ARGUMENT,
    ]);
    expect(
      description.flows.filter((f) => f.form !== undefined).map((f) => f.name),
    ).toEqual(["set_project_secret"]);
    expect(readFileSync("flows/set-project-secret.ts", "utf8")).toMatch(
      /export async function main\(\n {2}project: string,\n {2}name: string,\n {2}value: string,\n\): Promise<SetProjectSecretResult>/,
    );
  });
});

describe("Didi's Answer a request form (unit: repo guard, D-501)", () => {
  it("is a called flow, never on a schedule, that no service's Windmill token can start", () => {
    const flow = description.flows.find((f) => f.name === "answer_request");
    expect(flow?.path).toBe(ANSWER_REQUEST_FLOW_PATH);
    expect(flow?.trigger).toBe("called");
    expect(flow?.entry).toBe("flows/answer-request.ts");
    expect(flow?.schedule).toBeUndefined();
    expect(flow?.job_token_scopes).toEqual([READ_VARIABLES_SCOPE]);
    expect([
      PLAN_APPROVAL_FLOW_PATH,
      ...RECEIVER_FLOW_PATHS,
      ...RUN_WATCHER_FLOW_PATHS,
    ]).not.toContain(flow?.path);
  });

  it("offers exactly the approval page's decision and size labels, the ones the core reads", () => {
    const file = "flows/answer-request.ts";
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.ES2022,
      true,
    );
    const main = source.statements.find(
      (s): s is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(s) && s.name?.text === "main",
    );
    const choices = (name: string): string[] => {
      const type = main?.parameters.find(
        (p) => ts.isIdentifier(p.name) && p.name.text === name,
      )?.type;
      if (!type || !ts.isUnionTypeNode(type)) return [];
      return type.types.map((t) =>
        ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal) ? t.literal.text : "?",
      );
    };
    expect(choices("decision")).toEqual(Object.keys(APPROVAL_CHOICE_LABELS));
    // Empty is skipping the size call, as on the page (D-278).
    expect(choices("smallTweak")).toEqual(["", ...Object.keys(SMALL_TWEAK_LABELS)]);
  });
});

describe("the build from the app (unit: repo guard, ADR 0129)", () => {
  it("is a called flow at the path the app's service starts, with no input", () => {
    const flow = description.flows.find((f) => f.name === "build_from_chat");
    expect(flow).toMatchObject({
      path: BUILD_FROM_CHAT_FLOW_PATH,
      entry: "flows/build-from-chat.ts",
      trigger: "called",
      job_token_scopes: [READ_VARIABLES_SCOPE],
    });
    expect(flow?.schedule).toBeUndefined();
    expect(readFileSync("flows/build-from-chat.ts", "utf8")).toContain("main():");
  });
});

describe("Didi's form to submit a plan by hand (unit: repo guard, D-383, O-129)", () => {
  it("is a called flow, never on a schedule, that no service's Windmill token can start", () => {
    const flow = description.flows.find((f) => f.name === "submit_plan");
    expect(flow?.path).toBe("f/foreman/submit_plan");
    expect(flow?.trigger).toBe("called");
    expect(flow?.entry).toBe("flows/submit-plan.ts");
    expect(flow?.schedule).toBeUndefined();
    expect(flow?.job_token_scopes).toEqual([READ_VARIABLES_SCOPE]);
    expect([
      PLAN_APPROVAL_FLOW_PATH,
      ...RECEIVER_FLOW_PATHS,
      ...RUN_WATCHER_FLOW_PATHS,
    ]).not.toContain(flow?.path);
  });
});

describe("a flow entry holds no rule (unit: repo guard, build plan M3.1)", () => {
  const contracts = machine2();
  const names = new Set([...Object.keys(contracts.states), ...GUARD_NAMES]);
  /**
   * Every state or guard a source names in a string literal. A flow result's `outcome` is not a
   * state: the cancel-runs flow's `outcome: "cancelled"` shares its word with the Cancelled state
   * (D-305).
   */
  const namedRules = (source: string): string[] =>
    [...source.matchAll(/(?<!outcome: )["'`]([^"'`\n]*)["'`]/g)]
      .map((m) => m[1] ?? "")
      .filter((text) => names.has(text));

  it.each(entryFiles)("%s is short and names no state or guard", (file) => {
    const source = readFileSync(file, "utf8");
    expect(source.split("\n").length).toBeLessThanOrEqual(MAX_ENTRY_LINES);
    expect(namedRules(source)).toEqual([]);
  });

  it("the check finds a state or a guard named in a flow", () => {
    expect(
      namedRules(`if (node.state === "in_qa_review" && pass('ci_green_on_head')) {}`),
    ).toEqual(["in_qa_review", "ci_green_on_head"]);
  });
});

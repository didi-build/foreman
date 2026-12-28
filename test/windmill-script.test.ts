// Seam: how a flow entry and its bundle become the one script Windmill stores (unit, D-637): the
// text Windmill's parser reads the form from, and, run with Node as Windmill runs it, that `main`
// and each list reach the bundle's own functions. The bundles here are small made-up ones; the
// real entries go through scripts/windmill-bundle.ts in test/windmill-bundle.test.ts.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { windmillScript } from "../scripts/lib/windmill-script.ts";

const work = mkdtempSync(join(tmpdir(), "windmill-script-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** What `call` gives when the script is run as a module by Node, in a folder with no package. */
const runScript = (script: string, call: string): unknown => {
  const dir = mkdtempSync(join(work, "run-"));
  writeFileSync(join(dir, "script.mts"), script);
  writeFileSync(
    join(dir, "run.mjs"),
    `import * as script from "./script.mts";\nconsole.log(JSON.stringify(await ${call}));\n`,
  );
  const result = spawnSync(process.execPath, ["--no-warnings", "run.mjs"], {
    cwd: dir,
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
};

const ENTRY = "flows/probe.ts";
const FORM = `import { load } from "./lib/load.ts";
/** A list Windmill fills. */
export type DynSelect_openItems = string;
interface Filter { text: string }
const hidden = load();
export async function openItems(filter: Filter) {
  return hidden.list(filter);
}
export async function unrelated() {}
export async function main(
  project: "shop" | "blog",
  item: DynSelect_openItems,
  days: number = 7,
  note?: string,
) {
  return hidden.run(project, item, days, note);
}
`;
const FORM_BUNDLE = `"use strict";
const { basename } = require("node:path");
module.exports = {
  main: async (...given) => ({ given, base: basename("/a/b") }),
  openItems: async (filter) => [{ value: filter.text, label: "One" }],
};
`;

describe("the script Windmill stores for an entry (unit, D-637)", () => {
  it("keeps main's parameters and types as the entry writes them, and none of the entry's own code", () => {
    const script = windmillScript(ENTRY, FORM, FORM_BUNDLE);
    expect(script.split("\n")[0]).toBe("//nodejs");
    expect(script).toContain("export type DynSelect_openItems = string;");
    expect(script).toContain("interface Filter { text: string }");
    expect(script).toContain(
      'export async function main(project: "shop" | "blog", item: DynSelect_openItems, days: number = 7, note?: string) {',
    );
    expect(script).toContain("export async function openItems(filter: Filter) {");
    expect(script).toContain(FORM_BUNDLE.trimEnd());
    expect(script).not.toContain("./lib/load.ts");
    expect(script).not.toContain("hidden");
    expect(script).not.toContain("unrelated");
  });

  it("passes main's arguments and defaults on to the bundle, which can require Node's modules", () => {
    const script = windmillScript(ENTRY, FORM, FORM_BUNDLE);
    expect(runScript(script, 'script.main("shop", "42")')).toEqual({
      given: ["shop", "42", 7, null],
      base: "b",
    });
  });

  it("passes a list's arguments on to the bundle", () => {
    const script = windmillScript(ENTRY, FORM, FORM_BUNDLE);
    expect(runScript(script, 'script.openItems({ text: "x" })')).toEqual([
      { value: "x", label: "One" },
    ]);
  });

  it("takes an entry whose main has no parameter", () => {
    const script = windmillScript(
      ENTRY,
      "export async function main() {\n  return 1;\n}\n",
      "exports.main = async () => 'from the bundle';\n",
    );
    expect(runScript(script, "script.main()")).toBe("from the bundle");
  });

  it.each([
    ["no main", "export async function other() {}", "exports no function main"],
    [
      "a main that is not exported",
      "async function main() {}",
      "exports no function main",
    ],
    [
      "a list without its function",
      "export type DynSelect_items = string;\nexport async function main(item: DynSelect_items) {}",
      "exports no function items",
    ],
    [
      "a taken-apart parameter",
      "export async function main({ id }: { id: string }) {}",
      "main has a parameter that is not a plain name",
    ],
    [
      "a rest parameter",
      "export async function main(...ids: string[]) {}",
      "main has a parameter that is not a plain name",
    ],
    [
      "a default that needs the entry's code",
      "const day = 7;\nexport async function main(days: number = day) {}",
      "main has a default for days that is not a plain value",
    ],
  ])("refuses %s, naming the entry", (_what, source, message) => {
    expect(() => windmillScript(ENTRY, source, "")).toThrow(message);
    expect(() => windmillScript(ENTRY, source, "")).toThrow(ENTRY);
  });
});

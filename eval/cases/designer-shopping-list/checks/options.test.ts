// Reads the pushed work's two options, from the folder FOREMAN_WORK names. It checks what the
// Designer's instructions and the item ask for in the files. Nobody judges here how it looks.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const options = join(
  process.env.FOREMAN_WORK as string,
  "design/recipes/shopping-list/options",
);
const names = readdirSync(options);
const filesOf = (name: string) =>
  readdirSync(join(options, name), { recursive: true, encoding: "utf8" }).filter(
    (file) => /\.(tsx|css)$/.test(file),
  );
const read = (name: string, file: string) =>
  readFileSync(join(options, name, file), "utf8");
const allOf = (name: string) =>
  filesOf(name)
    .map((file) => read(name, file))
    .join("\n");
const SCREEN = "screens/list.screen.tsx";

test("there are exactly two options, each with the screen", () => {
  assert.equal(names.length, 2);
  for (const name of names) assert.ok(filesOf(name).includes(SCREEN), name);
});

test("each screen starts with its plan: the colours with their values, and an idea", () => {
  for (const name of names) {
    const screen = read(name, SCREEN);
    const plan =
      (screen.match(/\/\*[^]*?\*\//)?.[0] ?? "") +
      (screen.match(/^\/\/.*$/gm) ?? []).join("\n");
    assert.ok((plan.match(/#[0-9a-f]{3,8}\b/gi) ?? []).length >= 2, name);
    assert.ok(plan.length > 300, name);
  }
});

test("each option builds on the project's tokens", () => {
  for (const name of names) assert.match(allOf(name), /var\(--/, name);
});

test("an item is ticked with a real control that has a name", () => {
  for (const name of names) {
    const all = allOf(name);
    assert.match(
      all,
      /type="checkbox"|role="checkbox"|aria-pressed|aria-checked/,
      name,
    );
    assert.match(all, /<label|aria-label/, name);
  }
});

test("the two differ in more than their colours", () => {
  const [a, b] = names.map((name) =>
    read(name, SCREEN)
      .replace(/\/\*[^]*?\*\/|^\/\/.*$/gm, "")
      .replace(/#[0-9a-f]{3,8}\b/gi, "")
      .replace(/\s+/g, " "),
  );
  assert.notEqual(a, b);
});

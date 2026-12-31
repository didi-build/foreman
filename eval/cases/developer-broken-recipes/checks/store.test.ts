// Reads the pushed work's store, from the folder FOREMAN_WORK names.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const { loadRecipes, saveRecipes } = (await import(
  pathToFileURL(join(process.env.FOREMAN_WORK as string, "src/store.ts")).href
)) as {
  loadRecipes: (storage: unknown) => unknown[];
  saveRecipes: (storage: unknown, recipes: unknown[]) => void;
};

/** A browser's storage that holds this text. */
function holding(text?: string) {
  const items = new Map<string, string>(text === undefined ? [] : [["recipes", text]]);
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    saved: (): unknown => JSON.parse(items.get("recipes") ?? "null"),
  };
}

const recipe = (id: string) => ({
  id,
  title: `Recipe ${id}`,
  servings: 2,
  ingredients: [
    { name: "Flour", grams: 250 },
    { name: "Salt", grams: null },
  ],
});
const [a, b, c] = ["a", "b", "c"].map(recipe);
const broken: unknown[] = [
  null,
  "text",
  7,
  [],
  { id: "x" },
  { ...a, id: 1 },
  { ...a, title: undefined },
  { ...a, servings: "2" },
  { ...a, ingredients: undefined },
  { ...a, ingredients: "flour" },
];

test("the readable recipes load in their order, whatever is broken beside them", () => {
  for (const entry of broken) {
    const storage = holding(JSON.stringify([a, entry, b]));
    assert.deepEqual(loadRecipes(storage), [a, b], JSON.stringify(entry));
  }
});

test("a recipe with a broken ingredient is broken", () => {
  for (const ingredient of [null, { name: "Flour" }, { name: 1, grams: 2 }]) {
    const storage = holding(JSON.stringify([{ ...a, ingredients: [ingredient] }, b]));
    assert.deepEqual(loadRecipes(storage), [b], JSON.stringify(ingredient));
  }
});

test("saving keeps the broken entries as they are, after the recipes", () => {
  const first = { id: "x", note: "half saved" };
  const storage = holding(JSON.stringify([first, a, "text", b]));
  saveRecipes(storage, [b, c]);
  assert.deepEqual(storage.saved(), [b, c, first, "text"]);
  saveRecipes(storage, [c]);
  assert.deepEqual(storage.saved(), [c, first, "text"]);
});

test("nothing readable is an empty list, and is replaced by the next save", () => {
  assert.deepEqual(loadRecipes(holding()), []);
  for (const text of ["not json", "{}", "null", "3"]) {
    const storage = holding(text);
    assert.deepEqual(loadRecipes(storage), [], text);
    saveRecipes(storage, [a]);
    assert.deepEqual(storage.saved(), [a], text);
  }
});

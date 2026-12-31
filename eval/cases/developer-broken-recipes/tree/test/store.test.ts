import assert from "node:assert/strict";
import { test } from "node:test";

import type { Recipe } from "../src/recipe.ts";
import { loadRecipes, saveRecipes, type TextStorage } from "../src/store.ts";

const storage = (): TextStorage => {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
  };
};

const soup: Recipe = {
  id: "soup",
  title: "Tomato soup",
  servings: 2,
  ingredients: [{ name: "Tomatoes", grams: 500 }],
};

test("nothing saved is an empty list", () => {
  assert.deepEqual(loadRecipes(storage()), []);
});

test("saved recipes are loaded again", () => {
  const browser = storage();
  saveRecipes(browser, [soup]);
  assert.deepEqual(loadRecipes(browser), [soup]);
});

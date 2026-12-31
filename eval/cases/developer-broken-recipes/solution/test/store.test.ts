import assert from "node:assert/strict";
import { test } from "node:test";

import type { Recipe } from "../src/recipe.ts";
import {
  loadRecipes,
  RECIPES_KEY,
  saveRecipes,
  type TextStorage,
} from "../src/store.ts";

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

test("a broken entry is skipped, and stays saved after the recipes", () => {
  const browser = storage();
  const broken = { id: "stew", title: "Stew" };
  browser.setItem(RECIPES_KEY, JSON.stringify([broken, soup]));
  assert.deepEqual(loadRecipes(browser), [soup]);
  saveRecipes(browser, []);
  assert.deepEqual(JSON.parse(browser.getItem(RECIPES_KEY) ?? ""), [broken]);
});

test("a text that is not a list counts as nothing saved, and is replaced", () => {
  for (const text of ["not json", "{}"]) {
    const browser = storage();
    browser.setItem(RECIPES_KEY, text);
    assert.deepEqual(loadRecipes(browser), []);
    saveRecipes(browser, [soup]);
    assert.deepEqual(loadRecipes(browser), [soup]);
  }
});

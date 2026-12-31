import type { Ingredient, Recipe } from "./recipe.ts";

/** The part of the browser's storage that the store uses. */
export interface TextStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const RECIPES_KEY = "recipes";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isIngredient = (value: unknown): value is Ingredient =>
  isObject(value) &&
  typeof value.name === "string" &&
  (value.grams === null || typeof value.grams === "number");

const isRecipe = (value: unknown): value is Recipe =>
  isObject(value) &&
  typeof value.id === "string" &&
  typeof value.title === "string" &&
  typeof value.servings === "number" &&
  Array.isArray(value.ingredients) &&
  value.ingredients.every(isIngredient);

/** Every saved entry, or none when the saved text is not a list. */
function savedEntries(storage: TextStorage): unknown[] {
  try {
    const saved: unknown = JSON.parse(storage.getItem(RECIPES_KEY) ?? "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

export const loadRecipes = (storage: TextStorage): Recipe[] =>
  savedEntries(storage).filter(isRecipe);

/** Saves the recipes. Entries that cannot be read stay as they are, after them. */
export function saveRecipes(storage: TextStorage, recipes: readonly Recipe[]): void {
  const broken = savedEntries(storage).filter((entry) => !isRecipe(entry));
  storage.setItem(RECIPES_KEY, JSON.stringify([...recipes, ...broken]));
}

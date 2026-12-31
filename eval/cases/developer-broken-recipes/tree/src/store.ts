import type { Recipe } from "./recipe.ts";

/** The part of the browser's storage that the store uses. */
export interface TextStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const RECIPES_KEY = "recipes";

const isRecipe = (value: unknown): value is Recipe => {
  const recipe = value as Recipe;
  return typeof recipe.id === "string" && typeof recipe.title === "string";
};

export function loadRecipes(storage: TextStorage): Recipe[] {
  const saved = JSON.parse(storage.getItem(RECIPES_KEY) ?? "[]") as unknown[];
  for (const entry of saved) {
    if (!isRecipe(entry)) throw new Error("a saved recipe is broken");
  }
  return saved as Recipe[];
}

export function saveRecipes(storage: TextStorage, recipes: readonly Recipe[]): void {
  storage.setItem(RECIPES_KEY, JSON.stringify(recipes));
}

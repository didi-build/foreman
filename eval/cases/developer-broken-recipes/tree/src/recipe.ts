export interface Ingredient {
  name: string;
  /** In grams, or null for "to taste". */
  grams: number | null;
}

export interface Recipe {
  id: string;
  title: string;
  servings: number;
  ingredients: Ingredient[];
}

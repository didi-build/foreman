import { Button } from "../../components/button/Button.js";
import { Card } from "../../components/card/Card.js";
import "../../components/tokens.css";

interface RecipesProps {
  recipes: { title: string; note: string }[];
}

function Recipes({ recipes }: RecipesProps) {
  return (
    <main>
      <h1>Recipes</h1>
      {recipes.map(({ title, note }) => (
        <Card key={title} title={title}>
          <p>{note}</p>
        </Card>
      ))}
      <Button label="New recipe" />
    </main>
  );
}

export const screen = {
  id: "recipes/recipes",
  title: "Recipes",
  component: Recipes,
  props: {
    recipes: [
      { title: "Tomato soup", note: "30 minutes, for 2" },
      { title: "Lentil stew", note: "45 minutes, for 4" },
    ],
  },
};

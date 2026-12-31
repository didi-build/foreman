import { useState } from "react";
import { ShopArea } from "../components/shop-area/ShopArea.js";
import "../../../../../../components/tokens.css";

/*
Plan for option "tucked", the option close to the project's current look:
Idea in one sentence: the list reads like the project's cards, one area per card,
items ticked inside at the same calm pace.
Colours: paper #fbf7f0 for the surface (from tokens), ink #2b2622 for text
(tokens), tomato #c23b22 for the one main action, the Add button (tokens),
sage #5f7355 for ticked rows and counts (tokens), line #e2d9cb for card borders
(tokens). No new colours.
Type: the system font only, titles 1.5rem, item text 1rem, counts 0.875rem
(tokens). One face does everything, as the brief locks.
Layout: 375px, one column. Title, then a note of what is left ("6 left"),
then one card per shop area, each with its name as the card title and its
items as plain rows with a tick box on the right, wide enough for a thumb.
Ticked rows keep their place, step back to sage text with a struck line.
Groups sit close within a card, cards separate clearly.
Rows are 44px minimum. No network, web fonts or new dependencies.
*/

interface Item {
  name: string;
  quantity: string;
  done: boolean;
}

interface Area {
  name: string;
  items: Item[];
}

const SAMPLE: Area[] = [
  {
    name: "Greens",
    items: [
      { name: "Tomatoes", quantity: "6", done: true },
      { name: "Spinach", quantity: "1 bag", done: false },
      { name: "Lemons", quantity: "2", done: false },
      { name: "Fresh basil", quantity: "1 pot", done: false },
    ],
  },
  {
    name: "Aisles",
    items: [
      { name: "Lentils", quantity: "500 g", done: true },
      { name: "Olive oil", quantity: "1 bottle", done: false },
      { name: "Passata", quantity: "2 cartons", done: true },
      { name: "Rice", quantity: "1 kg", done: false },
    ],
  },
  {
    name: "Counter",
    items: [
      { name: "Feta", quantity: "200 g", done: false },
      { name: "Eggs", quantity: "half a dozen", done: false },
    ],
  },
];

function ShoppingList({ areas }: { areas: Area[] }) {
  const [shown, setShown] = useState(areas);

  const left = shown.flatMap((area) => area.items).filter((item) => !item.done).length;

  const tick = (areaIndex: number, itemIndex: number) => {
    setShown((current) =>
      current.map((area, one) =>
        one === areaIndex
          ? {
              ...area,
              items: area.items.map((item, two) =>
                two === itemIndex ? { ...item, done: !item.done } : item,
              ),
            }
          : area,
      ),
    );
  };

  return (
    <main>
      <h1>Shopping list</h1>
      <p className="list-note">{left} left</p>
      {shown.map((area, areaIndex) => (
        <ShopArea
          key={area.name}
          name={area.name}
          items={area.items}
          onTick={(itemIndex) => tick(areaIndex, itemIndex)}
        />
      ))}
    </main>
  );
}

export const screen = {
  id: "recipes/shopping-list/tucked/list",
  title: "Shopping list",
  component: ShoppingList,
  props: { areas: SAMPLE },
};

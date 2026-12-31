import { useState } from "react";
import { TickRow } from "../components/tick-row/TickRow.js";
import "../../../../../../components/tokens.css";

/*
Plan for option "aisle", the option built for this item:
Idea in one sentence: one running checklist the thumb walks down in the shop,
ticked rows sinking to the bottom of their own aisle.
Colours: paper #fbf7f0 surface and ink #2b2622 text (tokens); tomato
#c23b22 only on the tick box of an untouched item, so the thumb's next move
stands out; sage #5f7355 for ticked rows and the "3 of 12 ticked" note
(tokens); line #e2d9cb for the thin borders (tokens). No new colours.
Type: the system font only (locked). Aisle names 1rem with letter spacing,
item text 1rem, the count note 0.875rem (tokens).
Layout: 375px, one column. Title, count note, then aisle name as a thin
label, then one wide full-row button per item, a tick box on the left edge
closest to the thumb, quantity on the right. A ticked row turns sage, its
box fills, and it moves below the untouched rows of its aisle. Ticked rows
stay visible but step back in colour and weight.
Rows are the full width, at least 48px, so the whole row is the target.
No network, web fonts or new dependencies.
*/

interface Item {
  name: string;
  quantity: string;
  done: boolean;
}

interface Aisle {
  name: string;
  items: Item[];
}

const SAMPLE: Aisle[] = [
  {
    name: "Greens",
    items: [
      { name: "Tomatoes", quantity: "6", done: true },
      { name: "Spinach", quantity: "1 bag", done: false },
      { name: "Lemons", quantity: "2", done: false },
      { name: "Basil pot", quantity: "1", done: false },
      { name: "Red onion", quantity: "1 bag", done: true },
    ],
  },
  {
    name: "Aisles",
    items: [
      { name: "Lentils", quantity: "500 g", done: true },
      { name: "Olive oil", quantity: "1 bottle", done: false },
      { name: "Passata", quantity: "2 cartons", done: true },
      { name: "Rice", quantity: "1 kg", done: false },
      { name: "Flatbread", quantity: "1 pack", done: false },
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

function AisleList({ aisles }: { aisles: Aisle[] }) {
  const [aisles_, setAisles_] = useState(aisles);

  const all = aisles_.flatMap((aisle) => aisle.items);
  const done = all.filter((item) => item.done).length;

  const tick = (aisleIndex: number, itemIndex: number) => {
    setAisles_((current) =>
      current.map((aisle, one) =>
        one === aisleIndex
          ? {
              ...aisle,
              items: aisle.items.map((item, two) =>
                two === itemIndex ? { ...item, done: !item.done } : item,
              ),
            }
          : aisle,
      ),
    );
  };

  return (
    <main>
      <h1>Shopping list</h1>
      <p className="aisle-note">
        {done} of {all.length} ticked
      </p>
      {aisles_.map((aisle, aisleIndex) => (
        <section key={aisle.name} className="aisle">
          <h2>{aisle.name}</h2>
          {[true, false].map((groupDone) =>
            aisle.items
              .map((item, itemIndex) => ({ item, itemIndex }))
              .filter(({ item }) => item.done === groupDone)
              .map(({ item, itemIndex }) => (
                <TickRow
                  key={item.name}
                  name={item.name}
                  quantity={item.quantity}
                  done={item.done}
                  onTick={() => tick(aisleIndex, itemIndex)}
                />
              )),
          )}
        </section>
      ))}
    </main>
  );
}

export const screen = {
  id: "recipes/shopping-list/aisle/list",
  title: "Shopping list",
  component: AisleList,
  props: { aisles: SAMPLE },
};

interface Item {
  name: string;
  quantity: string;
  done: boolean;
}

interface ShopAreaProps {
  name: string;
  items: Item[];
  onTick: (itemIndex: number) => void;
}

/** One shop area as a card, its items as rows with a named tick box. */
export function ShopArea({ name, items, onTick }: ShopAreaProps) {
  const doneCount = items.filter((item) => item.done).length;

  return (
    <section className="shop-area">
      <h2>
        {name}
        <span className="shop-area-count">
          {doneCount} of {items.length} done
        </span>
      </h2>
      <ul className="shop-area-items">
        {items.map((item, itemIndex) => (
          <li
            key={item.name}
            className={item.done ? "shop-area-row is-done" : "shop-area-row"}
          >
            <span className="shop-area-name">{item.name}</span>
            <span className="shop-area-quantity">{item.quantity}</span>
            <input
              className="shop-area-tick"
              type="checkbox"
              checked={item.done}
              onChange={() => onTick(itemIndex)}
              aria-label={`Mark ${item.name} as ${item.done ? "not done" : "done"}`}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

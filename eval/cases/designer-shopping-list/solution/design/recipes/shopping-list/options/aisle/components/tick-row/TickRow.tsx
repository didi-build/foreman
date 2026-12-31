import "./tick-row.css";

interface TickRowProps {
  name: string;
  quantity: string;
  done: boolean;
  onTick: () => void;
}

/** One item as a wide whole-row thumb target, tick box on the left edge. */
export function TickRow({ name, quantity, done, onTick }: TickRowProps) {
  return (
    <button
      type="button"
      className={done ? "tick-row is-done" : "tick-row"}
      onClick={onTick}
      aria-label={`Mark ${name} as ${done ? "not done" : "done"}`}
      aria-pressed={done}
    >
      <span className="tick-row-box" aria-hidden="true">
        {done ? "✓" : ""}
      </span>
      <span className="tick-row-name">{name}</span>
      <span className="tick-row-quantity">{quantity}</span>
    </button>
  );
}

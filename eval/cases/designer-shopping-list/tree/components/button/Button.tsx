import "./button.css";

interface ButtonProps {
  label: string;
  onPress?: () => void;
}

/** The one main action of a screen. */
export function Button({ label, onPress }: ButtonProps) {
  return (
    <button type="button" className="button" onClick={onPress}>
      {label}
    </button>
  );
}

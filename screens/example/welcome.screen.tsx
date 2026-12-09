// A sample screen entry (ADR 0120 section 4), as components/example-button is a sample component:
// it shows how a screen is put together from the project's components and filled with sample
// content. Replace it with the product's own screens. The date comes from the clock, which CI's
// screen render freezes (scripts/render-screenshots.ts), so every render shows the same one.
import { ExampleButton } from "../../components/example-button/ExampleButton.js";
import type { ScreenEntry } from "../../gallery/lib/types.js";
import "./welcome.css";

type WelcomeScreenProps = {
  name: string;
  unread: number;
};

function WelcomeScreen({ name, unread }: WelcomeScreenProps) {
  const today = new Date().toLocaleDateString("en-US", { dateStyle: "full" });
  return (
    <div className="example-welcome">
      <p className="example-welcome-date">{today}</p>
      <h1>Welcome back, {name}</h1>
      <p>You have {unread} new messages.</p>
      <div className="example-welcome-actions">
        <ExampleButton label="Read messages" />
        <ExampleButton label="Later" variant="secondary" />
      </div>
    </div>
  );
}

export const screen: ScreenEntry<WelcomeScreenProps> = {
  id: "example/welcome",
  title: "Example: welcome",
  component: WelcomeScreen,
  props: { name: "Sam", unread: 3 },
};

// The gallery's screen entries (ADR 0120 section 4), found by their files' paths so nobody edits
// a registry to show a screen: every `screens/<feature>/<screen>.screen.tsx`, and while exploring
// every `design/<area>/<feature>/options/<name>/screens/<screen>.screen.tsx`. Each file exports
// its entry as `screen` (./lib/types.ts `ScreenEntry`). The patterns are exactly those two
// layouts, one folder deep each, and the render step (scripts/render-screenshots.ts --kind
// screens) refuses a screen file under `screens/` or `design/` that they do not find, and an entry
// whose id is not `<feature>/<screen>` from its path.
import type { ScreenEntry } from "./lib/types.js";

const modules = import.meta.glob<ScreenEntry>(
  ["../screens/*/*.screen.tsx", "../design/*/*/options/*/screens/*.screen.tsx"],
  { eager: true, import: "screen" },
);

export type GalleryScreen = {
  /** The entry's file in the repository, for example `screens/example/welcome.screen.tsx`. */
  source: string;
  entry: ScreenEntry;
};

/** Every screen entry, in file order. */
export const galleryScreens: GalleryScreen[] = Object.entries(modules)
  .map(([path, entry]) => ({ source: path.replace(/^\.\.\//, ""), entry }))
  .sort((a, b) => (a.source < b.source ? -1 : 1));

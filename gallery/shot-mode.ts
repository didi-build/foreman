// The gallery's render modes for CI's screenshots (D-242, D-275 point 1, ADR 0120).
// `/gallery?entry=<id>&variant=<name>` shows exactly one entry's variant and nothing else, and
// `/gallery?screen=<file>` shows exactly one screen entry with its sample props, alone on the page
// (./screens.ts finds the screen entries). Both turn animations and transitions off and mark their
// frame ready once the page's fonts have loaded, so the render script
// (scripts/render-screenshots.ts) waits for that and screenshots the frame, or for a screen the
// whole page. The viewport, device scale, clock and randomness are fixed by the render script. The
// normal gallery page marks each entry, variant and screen, so the script can list them without
// reading the registry or the screen files itself.
//
// Plain constants with no React, so the render script can import them too.

/** The query parameters that turn a render mode on. */
export const SHOT_PARAMS = {
  entry: "entry",
  variant: "variant",
  /** The screen entry's file in the repository, for example `screens/example/welcome.screen.tsx`. */
  screen: "screen",
} as const;

/** Attributes the gallery sets for the render script. */
export const SHOT_ATTRIBUTES = {
  /** On the normal page's root, so the script knows it has rendered its lists. */
  listing: "data-gallery-listing",
  /** On each entry's section of the normal page: the entry id. */
  entry: "data-gallery-entry",
  /** On each entry's section of the normal page: the spec the entry links, when it links one. */
  spec: "data-gallery-spec",
  /** On each variant of the normal page: the variant name. */
  variant: "data-gallery-variant",
  /** On each screen's section of the normal page: the screen entry's id. */
  screen: "data-gallery-screen",
  /** On each screen's section of the normal page: the screen entry's file in the repository. */
  screenSource: "data-gallery-screen-source",
  /** On the render mode's frame, the element the script screenshots. */
  shot: "data-gallery-shot",
  /** On the screen render mode's frame: the screen entry's id. */
  screenShot: "data-gallery-screen-shot",
  /** On either frame: "true" once the fonts have loaded. */
  ready: "data-ready",
  /** Shown instead of the frame when the entry, variant or screen does not exist. */
  missing: "data-gallery-shot-missing",
} as const;

/** The class the render modes set on the root element; gallery.css turns animations off under it. */
export const SHOT_MODE_CLASS = "gallery-shot-mode";

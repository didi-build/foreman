import { useEffect, useState } from "react";
import { galleryEntries } from "./registry.js";
import { galleryScreens } from "./screens.js";
import { SHOT_ATTRIBUTES, SHOT_MODE_CLASS } from "./shot-mode.js";

/** Turns the render mode on for the page, and says when its fonts have loaded. */
function useShotMode(): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let live = true;
    document.documentElement.classList.add(SHOT_MODE_CLASS);
    void document.fonts.ready.then(() => {
      if (live) setReady(true);
    });
    return () => {
      live = false;
      document.documentElement.classList.remove(SHOT_MODE_CLASS);
    };
  }, []);

  return ready;
}

/** The render mode (./shot-mode.ts): one entry's variant in a plain frame, nothing else. */
export function GalleryShot({
  entryId,
  variantName,
}: {
  entryId: string;
  variantName: string;
}) {
  const ready = useShotMode();

  const entry = galleryEntries.find((e) => e.id === entryId);
  const variant = entry?.variants.find((v) => v.name === variantName);
  if (!entry || !variant) {
    return (
      <p {...{ [SHOT_ATTRIBUTES.missing]: "" }}>
        No gallery entry or variant by that name.
      </p>
    );
  }
  const Component = entry.component;
  return (
    <div
      className="gallery-shot"
      {...{
        [SHOT_ATTRIBUTES.shot]: entry.id,
        [SHOT_ATTRIBUTES.ready]: ready ? "true" : "false",
      }}
    >
      <Component {...variant.props} />
    </div>
  );
}

/**
 * The screen render mode (./shot-mode.ts, ADR 0120): one screen entry with its sample props, alone
 * on the page, which the render script screenshots whole.
 */
export function GalleryScreenShot({ source }: { source: string }) {
  const ready = useShotMode();

  const screen = galleryScreens.find((s) => s.source === source);
  if (!screen) {
    return <p {...{ [SHOT_ATTRIBUTES.missing]: "" }}>No screen entry in that file.</p>;
  }
  const Screen = screen.entry.component;
  return (
    <div
      {...{
        [SHOT_ATTRIBUTES.screenShot]: screen.entry.id,
        [SHOT_ATTRIBUTES.ready]: ready ? "true" : "false",
      }}
    >
      <Screen {...screen.entry.props} />
    </div>
  );
}

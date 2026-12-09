import type { ComponentType } from "react";

export type GalleryVariant = {
  name: string;
  props: Record<string, unknown>;
};

/**
 * The spec an entry is built from, on the spec-based design track (D-243). Optional since ADR 0120
 * section 4: a component approved as part of a screen has no spec. Only entries with a spec are in
 * CI's gallery bundle, whose version 1 manifest needs one for every shot.
 */
type GallerySpec =
  | { specPath: string; specMarkdown: string }
  | { specPath?: undefined; specMarkdown?: undefined };

export type GalleryEntry = {
  id: string;
  title: string;
  component: ComponentType<Record<string, unknown>>;
  variants: GalleryVariant[];
} & GallerySpec;

/**
 * A screen entry (ADR 0120 section 4): the `screen` export of a `<screen>.screen.tsx` file in
 * `screens/<feature>/`, or while exploring in an option folder's `screens/`. The gallery finds it
 * by its file's path (./screens.ts), so no registry lists it.
 */
export type ScreenEntry<Props extends object = Record<string, unknown>> = {
  /**
   * `<feature>/<screen>`: the feature's folder and the file's name without `.screen.tsx`. It stays
   * the same when the screen moves from its option folder to `screens/<feature>/`.
   */
  id: string;
  title: string;
  /** The screen, built from the project's components. */
  component: ComponentType<Props>;
  /** Realistic sample content, in the product's words. */
  props: Props;
};

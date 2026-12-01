// Where a run's model key is read (D-143, D-499). Each bot file names its provider's key by a
// secret path with the run's project in it, `projects/{project}/models/<provider>`. A project with
// no key of its own there uses the shared keys: the same path, with the project the setting
// `shared_model_keys` names (migration 0035, `{"project": "<slug>"}`) in place of its own. The
// first setting names the rehearsal's keys, the ones every project's keys were copies of. A
// project that gets a key of its own, for a spending limit of its own, uses that one.
//
// Only a key the secret store reports as missing falls back. Any other failed read refuses the
// run, so a project's own key is never passed over for the shared one. With no setting, nothing
// falls back and a project with no key of its own fails to start, as before D-499. A malformed
// setting refuses the run, naming the setting and never its value. Pure.
import { PROJECT_ENTRY_SLUG } from "./project-entry.ts";
import type { Json } from "./store.ts";

/** The setting that names the project whose model keys every project without its own uses. */
export const SHARED_MODEL_KEYS = "shared_model_keys";

export interface SharedModelKeys {
  /** The project whose key paths stand in for a project with no key of its own. */
  project: string;
}

/**
 * The setting read strictly: `{"project": "<slug>"}` and nothing else. Null when there is no
 * setting, so nothing falls back; undefined when it is malformed, which refuses the run.
 */
export function readSharedModelKeys(
  value: Json | undefined,
): SharedModelKeys | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== "project") return undefined;
  const { project } = value as { project: unknown };
  if (typeof project !== "string" || !PROJECT_ENTRY_SLUG.test(project))
    return undefined;
  return { project };
}

/**
 * Where a run's model key is read: the project's own path first, then, when a shared project is
 * set and is not the run's own, the shared project's path. `pathFor` fills the bot file's path
 * with a project slug.
 */
export function modelKeyPaths(
  pathFor: (projectSlug: string) => string,
  projectSlug: string,
  shared: SharedModelKeys | null,
): { own: string; shared?: string } {
  const own = pathFor(projectSlug);
  if (shared === null || shared.project === projectSlug) return { own };
  const fallback = pathFor(shared.project);
  return fallback === own ? { own } : { own, shared: fallback };
}

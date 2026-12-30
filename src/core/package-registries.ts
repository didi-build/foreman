// Each project's package registries: the setting `package_registries`, by project slug (D-187). A
// project with no entry gets none, so its Developer and Designer runs cannot install packages.
import type { Json, StoreOps } from "./store.ts";

/** The setting that lists each project's package registries (D-187), by project slug. */
export const PACKAGE_REGISTRIES_SETTING = "package_registries";

/** What a project made from Launchpad starts with: its lockfile uses npm's registry only (D-505). */
export const LAUNCHPAD_REGISTRIES: readonly string[] = ["registry.npmjs.org"];

const REGISTRIES_WRITER = "runner:new_project";

/**
 * Gives the project Launchpad's registries, in the caller's transaction. An entry already there is
 * kept as it is, and so is every other project's. False when the setting is not an object of
 * project slugs: nothing is written then.
 */
export async function giveLaunchpadRegistries(
  tx: Pick<StoreOps, "getSetting" | "lockSetting" | "setSetting">,
  slug: string,
  at: Date,
): Promise<boolean> {
  // The row first, so two projects made at once never drop each other's entry.
  await tx.lockSetting(PACKAGE_REGISTRIES_SETTING);
  const value: Json = (await tx.getSetting(PACKAGE_REGISTRIES_SETTING))?.value ?? {};
  if (typeof value !== "object" || Array.isArray(value)) return false;
  if (Object.hasOwn(value, slug)) return true;
  await tx.setSetting({
    key: PACKAGE_REGISTRIES_SETTING,
    value: { ...value, [slug]: [...LAUNCHPAD_REGISTRIES] },
    updatedBy: REGISTRIES_WRITER,
    updatedAt: at,
  });
  return true;
}

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Every component, screen and style of the project, options too. */
export const uiFiles = ["components", "screens", "design"]
  .filter((dir) => existsSync(dir))
  .flatMap((dir) =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(tsx|css)$/.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name)),
  )
  .sort();

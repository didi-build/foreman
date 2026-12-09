// Seam: unit, a repo guard (D-500). CI's render step for the screenshot bundles
// (scripts/render-screenshots.ts) is what a project's copy of the step will carry, so it must run
// on a small, fixed set of files and none of the runner's: the contract with the runner is
// src/core/screenshot-manifest.ts, which imports only a type. This holds the render step's
// runtime imports to that set, so a change that ties it to the runner again fails here first.
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

import { describe, expect, it } from "vitest";

/** Every file a module loads at run time, following relative imports and skipping type-only ones. */
function runtimeFiles(entry: string): string[] {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(
      /^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+"(\.[^"]+)"/gms,
    )) {
      const target = normalize(join(dirname(file), match[1] as string)).replace(
        /\.js$/,
        ".ts",
      );
      stack.push(target);
    }
  }
  return [...seen].sort();
}

describe("the screenshot render step's own files (unit: D-500)", () => {
  it("runs on five files, none of them the runner's", () => {
    expect(runtimeFiles("scripts/render-screenshots.ts")).toEqual([
      "gallery/shot-mode.ts",
      "scripts/lib/screenshot-bundle.ts",
      "scripts/render-screenshots.ts",
      "src/adapters/screenshots/png.ts",
      "src/core/screenshot-manifest.ts",
    ]);
  });

  it("runs the determinism check on the same kit files (ADR 0120 slice 1)", () => {
    expect(runtimeFiles("scripts/compare-renders.ts")).toEqual([
      "scripts/compare-renders.ts",
      "scripts/lib/screenshot-bundle.ts",
      "src/adapters/screenshots/png.ts",
      "src/core/screenshot-manifest.ts",
    ]);
  });

  it("keeps the manifest contract free of runtime imports", () => {
    expect(runtimeFiles("src/core/screenshot-manifest.ts")).toEqual([
      "src/core/screenshot-manifest.ts",
    ]);
  });
});

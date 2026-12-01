// Unit tests for where a run's model key is read (D-143, D-499). The task source's use of it, with
// the secret store's answers, is in test/flows/tasks.test.ts; the seeded setting is in
// test/db/schema.test.ts.
import { describe, expect, it } from "vitest";

import { modelKeyPaths, readSharedModelKeys } from "./model-keys.ts";
import type { Json } from "./store.ts";

const pathFor = (slug: string) => `projects/${slug}/models/deepinfra`;

describe("the shared model keys (unit: D-499)", () => {
  it("reads the setting strictly: a project slug and nothing else", () => {
    expect(readSharedModelKeys({ project: "rehearsal" })).toEqual({
      project: "rehearsal",
    });
    // No setting: nothing falls back.
    expect(readSharedModelKeys(undefined)).toBeNull();
    expect(readSharedModelKeys(null)).toBeNull();
    const malformed: Json[] = [
      "rehearsal",
      ["rehearsal"],
      {},
      { project: "Rehearsal" },
      { project: "re/hearsal" },
      { project: "" },
      { project: 7 },
      { project: "rehearsal", note: "x" },
      { slug: "rehearsal" },
    ];
    for (const value of malformed) {
      expect(readSharedModelKeys(value), JSON.stringify(value)).toBeUndefined();
    }
  });

  it("reads the project's own path first, then the shared project's", () => {
    expect(modelKeyPaths(pathFor, "form-trial", { project: "rehearsal" })).toEqual({
      own: "projects/form-trial/models/deepinfra",
      shared: "projects/rehearsal/models/deepinfra",
    });
  });

  it("has no fallback with no setting, for the shared project itself, or for a path with no project in it", () => {
    expect(modelKeyPaths(pathFor, "form-trial", null)).toEqual({
      own: "projects/form-trial/models/deepinfra",
    });
    expect(modelKeyPaths(pathFor, "rehearsal", { project: "rehearsal" })).toEqual({
      own: "projects/rehearsal/models/deepinfra",
    });
    expect(
      modelKeyPaths(() => "platform/models/anthropic", "form-trial", {
        project: "rehearsal",
      }),
    ).toEqual({ own: "platform/models/anthropic" });
  });
});

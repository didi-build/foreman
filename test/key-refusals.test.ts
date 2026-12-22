// Seam: unit. The pure rules of a run the model provider refused for its key (N-125, D-569,
// src/core/key-refusals.ts): which statuses count, the reason and Didi's question, and reading a
// recorded refusal back. The flow is in test/flows/key-refusal-flows.test.ts.
import { describe, expect, it } from "vitest";

import {
  isKeyRefusal,
  keyRefusalQuestion,
  keyRefusalReason,
  readKeyRefusal,
} from "../src/core/key-refusals.ts";

describe("key refusals (unit, D-569)", () => {
  it("counts only 401 and 403 as a refused key", () => {
    expect(isKeyRefusal(401)).toBe(true);
    expect(isKeyRefusal(403)).toBe(true);
    for (const status of [400, 402, 404, 429, 500, 529, undefined]) {
      expect(isKeyRefusal(status)).toBe(false);
    }
  });

  it("names the provider, the status and the key's paths, never a value", () => {
    const refusal = {
      provider: "anthropic",
      status: 401,
      type: "authentication_error",
      keyPaths: { own: "projects/app/models/anthropic" },
    };
    expect(keyRefusalReason("triage", refusal)).toBe(
      "the model provider anthropic refused the triage run's key (HTTP 401, authentication_error)",
    );
    expect(keyRefusalQuestion("triage", refusal)).toContain(
      "The run reads the key at projects/app/models/anthropic.",
    );
    expect(keyRefusalQuestion("triage", { ...refusal, keyPaths: null })).toContain(
      "The bot file names no key path for this provider.",
    );
  });

  it("reads a recorded refusal back, and nothing else", () => {
    const keyRefused = {
      bot: "qa",
      provider: "deepinfra",
      status: 403,
      keyPaths: {
        own: "projects/a/models/deepinfra",
        shared: "projects/b/models/deepinfra",
      },
    };
    expect(readKeyRefusal({ escalate: true, reason: "r", keyRefused })).toEqual({
      bot: "qa",
      refusal: {
        provider: "deepinfra",
        status: 403,
        keyPaths: keyRefused.keyPaths,
      },
    });
    expect(readKeyRefusal({ escalate: true, reason: "r" })).toBeNull();
    expect(readKeyRefusal({ keyRefused: { ...keyRefused, status: "403" } })).toBeNull();
    expect(readKeyRefusal(null)).toBeNull();
  });
});

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

test("every manifest is JSON with a kind and a version", () => {
  for (const name of readdirSync("infra")) {
    const manifest = JSON.parse(readFileSync(`infra/${name}`, "utf8"));
    assert.ok(manifest.kind, name);
    assert.ok(manifest.apiVersion, name);
  }
});

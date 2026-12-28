// Seam: the fixed bills in the app's Insights against the cost sheet they come from (D-616), so that
// neither changes alone.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { appUsage } from "../src/core/app-usage.ts";

const sheet = readFileSync("docs/costs.md", "utf8");

/** The monthly amount in the sheet's row for `item`. */
const perMonth = (item: string): number =>
  Number(new RegExp(`^\\| ${item} +\\| (\\d+) `, "m").exec(sheet)?.[1]);

it("sends the fixed amounts of the cost sheet", () => {
  const { bills } = appUsage({ counted: [], deepInfraDays: [] }, "2026-12-28");
  expect(bills.map(({ id, usdPerMonth }) => [id, usdPerMonth])).toEqual([
    [
      "digitalocean",
      perMonth("DigitalOcean cluster") + perMonth("DigitalOcean Spaces backups"),
    ],
    ["cloudflare", perMonth("Cloudflare")],
  ]);
  // Left out while its free plan is in use.
  expect(perMonth("Supabase")).toBe(0);
});

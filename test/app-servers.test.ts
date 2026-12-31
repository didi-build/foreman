// Seam: the servers the app's Insights shows (D-639) against what infra/ sets up and the cost
// sheet, so that none of them changes alone.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { platformObjects } from "../infra/kubernetes/platform.ts";
import { windmillObjects } from "../infra/kubernetes/windmill.ts";
import { APP_SERVERS } from "../src/core/app-servers.ts";
import { filledSettings } from "./admin-workflows-fixture.ts";

const read = (path: string): string => readFileSync(path, "utf8");
const stack = read("infra/stacks/factory/main.tf");

describe("the servers in Insights", () => {
  it("lists every service on the platform server, Foreman's own Windmill too (D-675)", () => {
    const { platform: settings } = filledSettings();
    const { clusterDns } = settings;
    const services = [
      ...platformObjects(settings, []),
      ...windmillObjects({ databasePort: 5432, clusterDns, connector: clusterDns }),
    ]
      .filter(({ kind }) => kind === "Deployment")
      .map(({ metadata }) => metadata.name);
    const platform = APP_SERVERS.find(({ id }) => id === "platform");
    expect(platform?.runs.map(({ name }) => name).sort()).toEqual(services.sort());
  });

  it("names one server for each node, the agents' included, which is there only while there is work (D-673)", () => {
    const pools = [...stack.matchAll(/^ +(\w+)_(?:node_count|max_nodes) += (\d+)$/gm)];
    expect(pools.map(([, pool, count]) => [pool, count])).toEqual(
      APP_SERVERS.map(({ id }) => [id, "1"]),
    );
  });

  it("gives the size, region and price of the nodes", () => {
    const size = /variable "node_size" \{[^}]*default += "s-(\d+)vcpu-(\d+)gb"/.exec(
      read("infra/stacks/factory/variables.tf"),
    );
    const price = /nodes \([^)]*\) at (\d+) each/.exec(read("docs/costs.md"));
    expect(stack).toMatch(/region += "tor1"/);
    for (const server of APP_SERVERS) {
      expect(server).toMatchObject({
        cpus: Number(size?.[1]),
        memoryGb: Number(size?.[2]),
        region: "Toronto",
        usdPerMonth: Number(price?.[1]),
      });
    }
  });
});

// Seam: the reconcile flow in live mode with a fake of GitHub's Platform runs on the memory store
// and the real contracts and guards (D-655, ADR 0138). A service that did not start after a deploy
// becomes one idea, the Council plans it in the same pass with Platform in its cast, and nothing is
// filed twice, for a healthy deploy, in dry run, or for a project not on Foreman's own cluster.
import { describe, expect, it } from "vitest";

import { run as reconcileFlow } from "../../flows/reconcile.ts";
import type { ServicesDown } from "../../src/core/cluster-release.ts";
import { DEPLOY_CHECK_SOURCE, isDeployCheckIdea } from "../../src/core/deploy-check.ts";
import { REPO } from "../reconcile-fixture.ts";
import { REPO_MAP } from "../triage-fixture.ts";
import { createFlowFixture, type FlowFixture } from "./flow-fixture.ts";

const down = (runId: number, ...names: string[]): ServicesDown => ({
  runId,
  runNumber: runId + 100,
  commitSha: "d".repeat(40),
  services: names.map((name) => ({ name, reason: "ImagePullBackOff" })),
});

async function onCluster(): Promise<FlowFixture> {
  const f = await createFlowFixture({ deployTarget: "cluster" });
  f.repoMaps.put(REPO, REPO_MAP);
  return f;
}

const ideas = async (f: FlowFixture) =>
  (await f.store.listNodes({ projectId: f.projectId })).filter(isDeployCheckIdea);

describe("a service that did not start after a deploy (flow: reconcile, D-655)", () => {
  it("becomes one idea, which the Council plans in the same pass with Platform in its cast", async () => {
    const f = await onCluster();
    await f.live();
    f.clusterReleases.down = down(7, "state-api", "run-watcher");

    const result = await reconcileFlow(f.deps);

    expect(result.deployChecks).toMatchObject([
      { step: "created", services: ["state-api", "run-watcher"] },
    ]);
    const [idea, ...more] = await ideas(f);
    expect(more).toEqual([]);
    expect(idea).toMatchObject({
      state: "submitted",
      title: "Did not start after a deploy: state-api, run-watcher",
      body: {
        source: DEPLOY_CHECK_SOURCE,
        foundBy: { workflow: "platform", runId: 7, runNumber: 107 },
      },
    });
    const council = f.tasksFor.find((t) => t.run.nodeId === idea?.id);
    expect(council?.run.bot).toBe("council");
    expect(council?.discussion?.cast).toEqual(["developer", "platform"]);
    expect(council?.input).toContain("state-api: ImagePullBackOff");
  });

  it("files nothing more for the same run, nor for a later run while the idea is open", async () => {
    const f = await onCluster();
    await f.live();
    f.clusterReleases.down = down(7, "state-api");
    await reconcileFlow(f.deps);
    expect((await reconcileFlow(f.deps)).deployChecks).toMatchObject([
      { step: "already_open" },
    ]);
    f.clusterReleases.down = down(8, "state-api");
    expect((await reconcileFlow(f.deps)).deployChecks).toMatchObject([
      { step: "already_open" },
    ]);
    // Another service is another problem.
    f.clusterReleases.down = down(9, "app-server");
    await reconcileFlow(f.deps);
    expect((await ideas(f)).map((i) => i.title)).toEqual([
      "Did not start after a deploy: state-api",
      "Did not start after a deploy: app-server",
    ]);
  });

  it("files nothing when every service started, and says so when GitHub cannot be read", async () => {
    const f = await onCluster();
    await f.live();
    expect((await reconcileFlow(f.deps)).deployChecks).toEqual([]);
    f.clusterReleases.fail = true;
    const result = await reconcileFlow(f.deps);
    expect(result.deployChecks).toMatchObject([{ step: "unreadable" }]);
    expect(result.problems.join()).toContain("last deploy came up could not be read");
    expect(await ideas(f)).toEqual([]);
  });

  it("does nothing in dry run, or for a project that is not on Foreman's own cluster", async () => {
    const dry = await onCluster();
    dry.clusterReleases.down = down(7, "state-api");
    expect((await reconcileFlow(dry.deps)).deployChecks).toBeNull();
    expect(await ideas(dry)).toEqual([]);

    const other = await createFlowFixture();
    await other.live();
    other.clusterReleases.down = down(7, "state-api");
    expect((await reconcileFlow(other.deps)).deployChecks).toEqual([]);
    expect(other.clusterReleases.reads).toEqual([]);
    expect(await ideas(other)).toEqual([]);
  });
});

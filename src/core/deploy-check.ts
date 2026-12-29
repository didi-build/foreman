// What Foreman does when a service did not start after a Platform apply (ADR 0138, D-655). The
// apply's own checks are plain code (.github/scripts/platform-checks.sh). When they name a service
// that did not start, the reconcile pass files one idea here, by the same front door as a run's
// finding (./finding-ideas.ts), and the Council plans it with Platform in its cast. No model runs
// for a deploy that works.
//
// Only a project on Foreman's own cluster target has a Platform workflow (./cluster-release.ts).
// One idea per run, and none while an earlier idea about one of the same services is open, so a
// failed fix does not pile up ideas. Under the kill switch or in dry run it writes nothing. The
// service names and reasons come from the adapter, checked against a fixed shape; no log and no
// error text is read. Plain logic over an injected store, clock and id source (D-162).
import type { ClusterReleases, ServicesDown } from "./cluster-release.ts";
import { isTerminalState, type Contracts } from "./contracts.ts";
import { ideaIsOpen, insertIdea, switchesHolding } from "./finding-ideas.ts";
import type { Clock, IdSource } from "./library.ts";
import type { Json, Node, Project, Store } from "./store.ts";

/** The mark on an idea filed because a service did not start after a deploy. */
export const DEPLOY_CHECK_SOURCE = "deploy_check";

export interface DeployCheckOptions {
  store: Store;
  clock: Clock;
  ids: IdSource;
  contracts: Contracts;
  clusterReleases: Pick<ClusterReleases, "servicesDown">;
}

/** What the pass did for one project with a service down, or whose runs could not be read. */
export interface DeployCheckStep {
  slug: string;
  step: "created" | "already_open" | "held" | "unreadable";
  services: string[];
}

const field = (value: Json | undefined, key: string): Json | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? value[key]
    : undefined;

/** Whether a node is an idea this pass filed. */
export const isDeployCheckIdea = (node: Pick<Node, "type" | "body">): boolean =>
  node.type === "idea" && field(node.body, "source") === DEPLOY_CHECK_SOURCE;

const servicesOf = (node: Pick<Node, "body">): string[] => {
  const services = field(node.body, "services");
  return Array.isArray(services)
    ? services.map((s) => field(s, "name")).filter((n) => typeof n === "string")
    : [];
};

const sameRun = (node: Pick<Node, "body">, down: ServicesDown): boolean =>
  field(field(node.body, "foundBy"), "runId") === down.runId;

function ideaFor(down: ServicesDown): { title: string; body: Json } {
  const names = down.services.map((s) => s.name).join(", ");
  return {
    title: `Did not start after a deploy: ${names}`,
    body: {
      source: DEPLOY_CHECK_SOURCE,
      description: [
        `Platform run #${down.runNumber} applied commit ${down.commitSha}, and these services did not run their new version within the time the check allows:`,
        ...down.services.map((s) => `- ${s.name}: ${s.reason}`),
        "The reason is the one Kubernetes gives for the service's pod. The service's old version may still be answering. Find what that commit changed for the service, such as its image pin or its manifest under infra/kubernetes, and propose the smallest change that makes it start. Going back to the last version that started is a good fix.",
      ].join("\n"),
      services: down.services.map((s) => ({ name: s.name, reason: s.reason })),
      foundBy: {
        workflow: "platform",
        runId: down.runId,
        runNumber: down.runNumber,
        commitSha: down.commitSha,
      },
    },
  };
}

export function createDeployChecks({
  store,
  clock,
  ids,
  contracts,
  clusterReleases,
}: DeployCheckOptions) {
  const terminal = (state: string) => isTerminalState(contracts, state);

  async function file(
    project: Project,
    down: ServicesDown,
  ): Promise<DeployCheckStep["step"]> {
    return store.transaction(async (tx) => {
      if (await switchesHolding(tx)) return "held";
      // Two passes at once take turns, so a run gets one idea.
      if (!(await tx.lockProject(project.id))) return "held";
      const nodes = await tx.listNodes({ projectId: project.id });
      const names = new Set(down.services.map((s) => s.name));
      for (const node of nodes.filter(isDeployCheckIdea)) {
        if (sameRun(node, down)) return "already_open";
        if (
          servicesOf(node).some((name) => names.has(name)) &&
          (await ideaIsOpen(tx, node, nodes, terminal))
        ) {
          return "already_open";
        }
      }
      await insertIdea(tx, {
        id: ids.next(),
        projectId: project.id,
        ...ideaFor(down),
        at: clock.now(),
      });
      return "created";
    });
  }

  return {
    /** Files an idea for each cluster-target project whose newest apply left a service down. */
    async pass(): Promise<DeployCheckStep[]> {
      const steps: DeployCheckStep[] = [];
      for (const project of await store.listProjects()) {
        if (project.deployTarget !== "cluster") continue;
        let down: ServicesDown | null;
        try {
          down = await clusterReleases.servicesDown(project.repo);
        } catch {
          steps.push({ slug: project.slug, step: "unreadable", services: [] });
          continue;
        }
        if (!down) continue;
        steps.push({
          slug: project.slug,
          step: await file(project, down),
          services: down.services.map((s) => s.name),
        });
      }
      return steps;
    },
  };
}

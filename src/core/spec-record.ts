// The runner's record of the Designer's spec (D-503, contracts/machine-2/design.yaml). The move out
// of Writing spec is guarded by `spec_edited_by_designer_only` and `scope_matches_plan`, and later
// `spec_components_exist` and QA's visual comparison read the same record: a `spec_paths` evidence
// row (docs/guards.md). Nothing wrote one, so every spec report was refused. The runner writes it
// itself, from GitHub and from its own records, never from the Designer's words: agents cannot
// write `spec_paths` (src/api/routes.ts, RUNNER_EVIDENCE).
//
// When. After a Designer run ends `success` in a state whose move is guarded by
// `spec_edited_by_designer_only` (Writing spec, from the contracts), and before the run's report
// asks for that move (flows/lib/builder-runs.ts), so the guards read the spec as the run left it.
// A run that started before the item entered its state records nothing: its report is stale.
//
// What, at the pull request's head on GitHub now (the run has ended, so its last push is there):
// - `paths`: the files the pull request changes in the approved option's feature folder,
//   `design/<area>/<feature>/` (the option's folder without `/options/<name>`), the options'
//   folders left out. The spec file `design/<area>/<feature>/spec.md` must be one of them, or
//   nothing is recorded and the report is refused as before: the spec is not where the contract
//   puts it.
// - `commits`: the pull request's commits that changed those paths, each with its git author's
//   email (`listPathCommits`), which `spec_edited_by_designer_only` compares with the setting
//   `designer_identity`: the git identity the Designer's image commits with (migration 0036).
// - `components`: the components the approved option marks (`data-component`, D-255), from the
//   runner's own capture of that option: the names the gallery must build.
// - `newFeatures` and `newFlows`: always empty. The Designer's instructions have it stop and ask
//   when the item needs more than the approved plan, so a spec it reports declares nothing beyond
//   it.
//
// The record is evidence on the head commit, by the runner, once per run and head. Plain logic
// over an injected store, contracts, clock, id source and GitHub reader (D-162).
import type { Contracts } from "./contracts.ts";
import type { GitHubReader } from "./github.ts";
import { latest, readCiRun } from "./guards/evidence.ts";
import type { Clock, IdSource } from "./library.ts";
import type { Json, Store } from "./store.ts";
import { approvedOptionRecord, readOptionScreenshot } from "./visual-comparison.ts";

/** The guard whose move the spec record is for (contracts/machine-2/design.yaml). */
export const SPEC_GUARD = "spec_edited_by_designer_only";

/** The setting naming the git identity the Designer commits with (migration 0036). */
export const DESIGNER_IDENTITY = "designer_identity";

const ACTOR = "runner";

export type SpecRecordStep =
  | { runId: string; step: "recorded"; evidenceId: string; headSha: string }
  | {
      runId: string;
      step:
        | "no_run"
        /** Not a Designer run that ended `success`. */
        | "not_designer_success"
        /** The item is in no state whose move needs the spec record. */
        | "not_writing_spec"
        /** The run started before the item entered its state. */
        | "stale"
        /** No pull request recorded for the item, or GitHub has none open for it. */
        | "no_pull_request"
        /** No option Didi approved, with the runner's capture of it. */
        | "no_approved_option"
        /** The pull request does not change `<feature>/spec.md`. */
        | "no_spec_file"
        /** No commit of the pull request changed the spec's files. */
        | "no_commits"
        /** This run's spec at this head is recorded already. */
        | "already_recorded";
    };

export interface SpecRecordsOptions {
  store: Store;
  contracts: Contracts;
  clock: Clock;
  ids: IdSource;
  github: Pick<GitHubReader, "getPullRequest" | "listChangedPaths" | "listPathCommits">;
}

/**
 * The states a Designer run writes the spec in: those whose forward move needs the spec record
 * (Writing spec, from the contracts). The run start tells the wrapper so (D-535).
 */
export function specStates(contracts: Contracts): Set<string> {
  return new Set(
    contracts.transitions
      .filter((m) => !m.escalation && m.guards.includes(SPEC_GUARD))
      .map((m) => m.from),
  );
}

/** The feature folder of an option folder `design/<area>/<feature>/options/<name>`. */
export function featureFolderOf(optionPath: string): string | null {
  const at = optionPath.lastIndexOf("/options/");
  return at > 0 ? optionPath.slice(0, at) : null;
}

/** The files of a feature's spec among a pull request's changed files: its folder, not options. */
export function specPathsIn(feature: string, changed: readonly string[]): string[] {
  return [
    ...new Set(
      changed.filter(
        (p) => p.startsWith(`${feature}/`) && !p.startsWith(`${feature}/options/`),
      ),
    ),
  ].sort();
}

export function createSpecRecords(options: SpecRecordsOptions) {
  const { store, contracts, clock, ids, github } = options;
  const inSpecStep = specStates(contracts);

  /** The components the approved option's captured page marks, sorted and unique. */
  async function markedComponents(nodeId: string, option: string): Promise<string[]> {
    const shot = latest(
      (await store.listEvidence({ nodeId, kind: "screenshot" })).filter(
        (e) => readOptionScreenshot(e.payload)?.option === option,
      ),
    );
    const regions = shot ? (readOptionScreenshot(shot.payload)?.regions ?? []) : [];
    return [...new Set(regions.map((r) => r.component))].sort();
  }

  return {
    /** Records the spec the Designer's run left on its pull request, or says why not. */
    async record(runId: string): Promise<SpecRecordStep> {
      const run = await store.getRun(runId);
      if (!run) return { runId, step: "no_run" };
      if (run.bot !== "designer" || run.endedAt === null || run.outcome !== "success") {
        return { runId, step: "not_designer_success" };
      }
      const node = run.nodeId ? await store.getNode(run.nodeId) : null;
      if (!node || !inSpecStep.has(node.state)) {
        return { runId, step: "not_writing_spec" };
      }
      if (run.startedAt.getTime() < node.stateSince.getTime()) {
        return { runId, step: "stale" };
      }
      const project = await store.getProject(node.projectId);
      const ci = latest(await store.listEvidence({ nodeId: node.id, kind: "ci_run" }));
      const number = ci ? readCiRun(ci.payload)?.pr : undefined;
      const pull =
        project && number !== undefined
          ? await github.getPullRequest(project.repo, number)
          : null;
      if (!project || !pull || pull.state !== "open") {
        return { runId, step: "no_pull_request" };
      }
      const approved = await approvedOptionRecord(store, node.id);
      const feature = approved ? featureFolderOf(approved.path) : null;
      if (!approved || !feature) return { runId, step: "no_approved_option" };

      const ref = `runner:spec_paths:${pull.headSha}:${run.id}`;
      const earlier = await store.listEvidence({
        nodeId: node.id,
        kind: "spec_paths",
        commitSha: pull.headSha,
      });
      if (earlier.some((e) => e.ref === ref))
        return { runId, step: "already_recorded" };

      const paths = specPathsIn(
        feature,
        await github.listChangedPaths(project.repo, pull.number),
      );
      if (!paths.includes(`${feature}/spec.md`)) return { runId, step: "no_spec_file" };
      const commits = await github.listPathCommits(
        project.repo,
        pull.number,
        pull.headSha,
        paths,
      );
      if (commits.length === 0) return { runId, step: "no_commits" };

      const payload: { [key: string]: Json } = {
        paths,
        components: await markedComponents(node.id, approved.name),
        commits: commits.map((c) => ({ sha: c.sha, author: c.authorEmail ?? "" })),
        newFeatures: [],
        newFlows: [],
      };
      const evidenceId = ids.next();
      await store.insertEvidence({
        id: evidenceId,
        nodeId: node.id,
        runId: run.id,
        kind: "spec_paths",
        ref,
        commitSha: pull.headSha,
        payload,
        recordedBy: ACTOR,
        recordedAt: clock.now(),
        supersedesId: null,
      });
      return { runId, step: "recorded", evidenceId, headSha: pull.headSha };
    },
  };
}

export type SpecRecords = ReturnType<typeof createSpecRecords>;

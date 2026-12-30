// What the runner does with Didi's tap on "Create project" (ADR 0139): runs the New project form
// with the card's values, writes down each part that is there, then looks for the two parts the form
// does not wait for. Pure over its ports.
import { setupStateOf, type BootstrapRuns } from "./bootstrap-access.ts";
import {
  createNewProjectForm,
  type NewProjectDeps,
  type NewProjectStep,
} from "./new-project.ts";
import {
  HELD_REASONS,
  isTooSlow,
  nextForTap,
  projectAddress,
  stopOf,
  TRY_ALONE_MS,
  type ProjectEventKind,
  type ProjectProposal,
  type ProjectTap,
  type StopReason,
} from "./project-proposals.ts";
import type { StagingChecker } from "./staging.ts";

export interface TappedProject {
  tap: ProjectTap;
  proposal: ProjectProposal;
}

export interface ProjectTaps {
  /** Those whose site is not there yet, the oldest first. */
  unfinished(): Promise<TappedProject[]>;
  /** Starts the newest try. False when another flow started it within `aloneMs`, or ended it. */
  begin(tap: ProjectTap, at: Date, aloneMs: number): Promise<boolean>;
  add(
    tap: ProjectTap,
    event: { kind: ProjectEventKind; reason?: StopReason },
    at: Date,
  ): Promise<void>;
}

export interface ProjectTapDeps extends NewProjectDeps {
  projectTaps: ProjectTaps;
  bootstrapRuns: BootstrapRuns;
  stagingChecker: StagingChecker;
}

export interface ProjectTapStep {
  messageId: string;
  /**
   * `set_up`: the form did all it does. `made`: the site is there. `waits`: nothing to do now, or
   * another flow has it.
   */
  outcome: "set_up" | "made" | "stopped" | "waits" | "failed";
  reason?: StopReason;
}

/** The form's steps after which a part of the card is there. The bucket comes before the Worker. */
const EVENT_AFTER: Partial<Record<NewProjectStep, ProjectEventKind>> = {
  placeholder: "storage",
  repository: "repository",
  record: "recorded",
};

export function createProjectTapRunner(deps: ProjectTapDeps) {
  const { projectTaps, clock } = deps;

  type Step = Omit<ProjectTapStep, "messageId">;

  async function stop(tap: ProjectTap, reason: StopReason): Promise<Step> {
    await projectTaps.add(tap, { kind: "stopped", reason }, clock.now());
    return { outcome: "stopped", reason };
  }

  async function create({ tap, proposal }: TappedProject): Promise<Step> {
    if (!(await projectTaps.begin(tap, clock.now(), TRY_ALONE_MS)))
      return { outcome: "waits" };
    const known = new Set(tap.events.map(({ kind }) => kind));
    const { slug, displayName, purpose, collectsPersonalData, objectStorage } =
      proposal;
    const made = await createNewProjectForm(deps).create(
      { slug, displayName, purpose, collectsPersonalData, objectStorage },
      async (step) => {
        const kind = EVENT_AFTER[step];
        if (kind !== undefined && !known.has(kind))
          await projectTaps.add(tap, { kind }, clock.now());
      },
    );
    const { outcome, reason } = made;
    // A switch was turned on meanwhile. The try goes on by itself once it is off.
    if (outcome === "dry_run" || (reason !== undefined && HELD_REASONS.has(reason)))
      return { outcome: "waits" };
    if (reason !== undefined) return stop(tap, reason);
    await projectTaps.add(tap, { kind: "set_up" }, clock.now());
    return { outcome: "set_up" };
  }

  /** Looks for the web address and the first version, which come minutes after the form. */
  async function look({ tap, proposal }: TappedProject): Promise<Step> {
    const { slug } = proposal;
    const now = clock.now();
    const project = await deps.store.getProjectBySlug(slug);
    if (project === null) return { outcome: "waits" };
    if (
      !tap.events.some(({ kind }) => kind === "address") &&
      (await deps.publicNames.inUse(projectAddress(slug)).catch(() => false))
    )
      await projectTaps.add(tap, { kind: "address" }, now);
    // Any commit will do: the placeholder serves none, so a marker is a build of the project's CI.
    const site = await deps.stagingChecker.check({ project, commitSha: "" });
    if (site.result === "pass") {
      await projectTaps.add(tap, { kind: "site" }, now);
      return { outcome: "made" };
    }
    if (stopOf(tap) !== null) return { outcome: "waits" };
    const setup = setupStateOf(await deps.bootstrapRuns.latestRestart(slug));
    // A repository whose main is protected was set up some other way (D-542).
    if (setup === "failed" && !(await deps.bootstrapRuns.mainProtected(slug)))
      return stop(tap, "no_setup");
    return isTooSlow(tap, now) ? stop(tap, "too_slow") : { outcome: "waits" };
  }

  return {
    /** Takes every tap that is not finished. One that fails does not stop the others. */
    async pass(): Promise<ProjectTapStep[]> {
      const steps: ProjectTapStep[] = [];
      for (const tapped of await projectTaps.unfinished()) {
        const { messageId } = tapped.tap;
        try {
          const next = nextForTap(tapped.tap, clock.now());
          const step: Step =
            next === "create"
              ? await create(tapped)
              : next === "look"
                ? await look(tapped)
                : { outcome: "waits" };
          steps.push({ messageId, ...step });
        } catch {
          steps.push({ messageId, outcome: "failed" });
        }
      }
      return steps;
    },
  };
}

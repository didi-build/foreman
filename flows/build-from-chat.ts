// Takes what Didi did in the app: the answers to open requests (ADR 0131), the taps on "Build it"
// (ADR 0129, D-598) and those on "Create project" (ADR 0139). The app's service starts it after each one, with a Windmill token that can start
// nothing else, which is why it keeps the name of its first job. It takes everything that waits, so
// one whose own start failed goes along. The reconcile pass does the same, as the safety net.
import { takeAppAnswers, type AppAnswerStep } from "./lib/app-answers.ts";
import { withFlowDeps, type FlowDeps } from "./lib/compose.ts";
import { takeProjectTaps } from "./lib/project-taps.ts";
import { takeThreadBuilds, type ThreadBuildsResult } from "./lib/thread-builds.ts";
import type { ProjectTapStep } from "../src/core/project-taps.ts";
import { windmillEnvironment } from "./lib/windmill.ts";

export type FromAppResult = ThreadBuildsResult & {
  answers: AppAnswerStep[];
  projects: ProjectTapStep[];
};

export async function run(deps: FlowDeps): Promise<FromAppResult> {
  const answers = await takeAppAnswers(deps);
  const builds = await takeThreadBuilds(deps);
  // Last, since making a project takes a minute or two.
  return { answers, ...builds, projects: await takeProjectTaps(deps) };
}

export async function main(): Promise<FromAppResult> {
  return withFlowDeps(windmillEnvironment(), run);
}

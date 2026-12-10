// Test support for a design item in In QA review on the reconcile fixture (D-242, D-250, D-281):
// CI's runs at the approved option's commit and the head (with the PR's changed paths, for D-279),
// Didi's approval naming option `a`, and the runner's screenshot of that option at its capture
// commit, which the approved option's record reads. Synthetic data only: a white page with a blue
// button and a dark label, drawn in code.
import { createHash } from "node:crypto";

import { encodePng } from "../src/adapters/screenshots/png.ts";
import { visualApprovalTopic } from "../src/core/guards/design.ts";
import type { Run } from "../src/core/store.ts";
import {
  optionScreenshotPayload,
  type OptionShot,
} from "../src/core/visual-comparison.ts";
import { paintBox, solidRaster } from "../src/core/visual-diff.ts";
import { HEAD, type ReconcileFixture } from "./reconcile-fixture.ts";

export const OPTION_COMMIT = "c".repeat(40);
export const OPTION_PATH = "design/gallery/example-button/options/a";
/**
 * What the item's PR changes at the head: a design item's usual files (D-279 reads them). No
 * option folder: since D-550 one in the PR fails QA's guards on its own.
 */
export const HEAD_CHANGED_PATHS = [
  "components/example-button/ExampleButton.tsx",
  "design/gallery/example-button/spec.md",
  "gallery/registry.ts",
];

type Rgba = readonly [number, number, number, number];
const WHITE: Rgba = [255, 255, 255, 255];
const BLUE: Rgba = [20, 60, 200, 255];
const DARK: Rgba = [30, 30, 30, 255];

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export interface VisualSetup {
  nodeId: string;
  designerRun: Run;
}

export async function setupVisual(f: ReconcileFixture): Promise<VisualSetup> {
  const node = await f.node("in_qa_review", {
    track: "design",
    ownerRole: "qa",
    title: "Example button",
  });
  // CI's runs at the option's capture commit and at the head, with the PR's changed paths, so
  // the screenshot pipeline check (D-279) can read them.
  await f.evidence(
    node.id,
    "ci_run",
    { conclusion: "success", pr: 7, changedPaths: [`${OPTION_PATH}/index.html`] },
    { commitSha: OPTION_COMMIT },
  );
  await f.evidence(
    node.id,
    "ci_run",
    { conclusion: "success", pr: 7, changedPaths: HEAD_CHANGED_PATHS },
    { commitSha: HEAD },
  );
  await f.store.insertDecision({
    id: f.deps.ids.next(),
    projectId: f.projectId,
    nodeId: node.id,
    kind: "approval",
    scope: { topicKey: visualApprovalTopic(node.id), outcome: "approved", option: "a" },
    textVerbatim: "Option a, please.",
    byActor: "didi",
    recordedAt: f.clock.now(),
  });

  // The option page: 300x200 with the button at (40, 50), marked as the component's region.
  const page = paintBox(
    paintBox(
      solidRaster(300, 200, WHITE),
      { x: 40, y: 50, width: 80, height: 30 },
      BLUE,
    ),
    { x: 50, y: 62, width: 40, height: 6 },
    DARK,
  );
  const pagePng = encodePng(page);
  const shot: OptionShot = {
    option: "a",
    path: OPTION_PATH,
    file: "options/a.png",
    sha256: sha256(pagePng),
    width: 300,
    height: 200,
    regions: [
      {
        component: "example-button",
        variant: null,
        x: 30,
        y: 40,
        width: 100,
        height: 50,
      },
    ],
  };
  await f.evidence(node.id, "screenshot", optionScreenshotPayload(shot), {
    commitSha: OPTION_COMMIT,
  });

  const designerRun = await f.run(node.id, "designer", 30, {
    endedAt: f.clock.now(),
    outcome: "success",
  });
  return { nodeId: node.id, designerRun };
}

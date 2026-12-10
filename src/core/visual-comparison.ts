// The approved option and CI's screenshot bundles, as the runner reads them (D-242). The runner,
// never an agent, reads CI's bundles through the `ScreenshotBundles` port: option capture
// (./option-capture.ts), the screen lock (./screen-lock.ts) and the Council's visual call
// (./visual-call.ts). Which option Didi approved is read from Didi's approval on the item's
// visual-approval request (`scope.option`, src/core/approvals.ts); the `screenshot` evidence the
// runner recorded for that option at exploration gives its folder and the commit it was captured
// at, for the Designer's and QA's input (D-243 rule 3, D-521).
//
// QA's visual comparison by a model (D-242, D-250), which this file planned and recorded, is gone
// (ADR 0120 slice 6a, D-551): the runner's pixel-exact screen lock records each head's
// `visual_comparison` instead (./screen-lock.ts).
//
// Plain logic over an injected store (D-162). It never quotes a file, an answer or an id.
import { visualApprovalTopic } from "./guards/design.ts";
import { latest } from "./guards/evidence.ts";
import type { Json, StoreOps } from "./store.ts";
import type { ApprovedOption } from "./task-input.ts";
import {
  MANIFEST_FIELDS,
  type BundleKind,
  type OptionRegion,
  type OptionShot,
} from "./screenshot-manifest.ts";

// ---- The screenshot bundles CI saves ------------------------------------------------------------

// The manifest's types and its strict reader are ./screenshot-manifest.ts, the one contract with
// CI's render step; the runner's readers take them from here as before.
export {
  OPTION_MARKERS,
  readScreenshotManifest,
  regionFromMarker,
  type BundleKind,
  type GalleryShot,
  type OptionRegion,
  type OptionShot,
  type ScreenshotManifest,
  type SpecFile,
} from "./screenshot-manifest.ts";

const { isObject, side, text, readRegion } = MANIFEST_FIELDS;
const { OPTION, FILE, SHA256, OPTION_PATH } = MANIFEST_FIELDS.patterns;

/** What CI saved for one commit: its manifest (`manifest.json`) and its files. */
export interface ScreenshotBundle {
  manifest: unknown;
  /**
   * The id of the GitHub Actions workflow run whose artifact this bundle is, from the same lookup
   * by commit (D-276). Option capture links Didi's visual-approval request to that run on any
   * repository (O-89, D-348); it checks the id before it builds the link.
   */
  workflowRunId: number;
  /** A file of the bundle by its path, or null when it is not there. */
  file(path: string): Promise<Uint8Array | null>;
}

/**
 * The port to CI's screenshot bundles. The adapter reads them as workflow artifacts with the runner
 * App's `actions: read` token (src/adapters/screenshots/github-artifacts.ts, D-267, O-125). Tests
 * pass a fake.
 */
export interface ScreenshotBundles {
  read(
    repo: string,
    commitSha: string,
    kind: BundleKind,
  ): Promise<ScreenshotBundle | null>;
}

/** The PNG reader and writer, ./visual-diff.ts's, as the runner's readers take it from here. */
export type { PngCodec } from "./visual-diff.ts";

// ---- The option screenshot the runner recorded --------------------------------------------------

/** The `screenshot` payload of a captured exploration option (docs/guards.md). */
export interface OptionScreenshotPayload {
  source: "option";
  option: string;
  path: string;
  file: string;
  sha256: string;
  width: number;
  height: number;
  regions: OptionRegion[];
}

/** Reads an option's `screenshot` payload, or null when it is not one. */
export function readOptionScreenshot(payload: Json): OptionScreenshotPayload | null {
  if (!isObject(payload) || payload.source !== "option") return null;
  const { option, path, file, sha256, width, height, regions } = payload;
  if (!text(option, OPTION) || !text(file, FILE) || !text(sha256, SHA256)) return null;
  if (!text(path, OPTION_PATH) || !path.endsWith(`/options/${option}`)) return null;
  if (!side(width) || !side(height) || !Array.isArray(regions)) return null;
  const parsed: OptionRegion[] = [];
  for (const r of regions) {
    const region = readRegion(r, width, height);
    if (!region) return null;
    parsed.push(region);
  }
  return {
    source: "option",
    option,
    path,
    file,
    sha256,
    width,
    height,
    regions: parsed,
  };
}

/** The payload the runner records for one captured option, from its manifest entry. */
export const optionScreenshotPayload = (shot: OptionShot): { [key: string]: Json } => ({
  source: "option",
  option: shot.option,
  path: shot.path,
  file: shot.file,
  sha256: shot.sha256,
  width: shot.width,
  height: shot.height,
  regions: shot.regions.map((r) => ({
    component: r.component,
    variant: r.variant,
    x: r.x,
    y: r.y,
    width: r.width,
    height: r.height,
  })),
});

const scopeOf = (value: Json): { [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};

/**
 * Didi's pick for the item: the `option` on Didi's latest active approval of the item's
 * visual-approval request, and the request that approval answered (`scope.gateRequestId`, null
 * when it names none), or null when no such approval names an option. The screen lock finds the
 * approved capture's commit from that request (./screen-lock.ts, ADR 0120 section 6.4).
 */
export async function approvedPick(
  store: Pick<StoreOps, "listDecisionsForNode">,
  nodeId: string,
): Promise<{ option: string; gateRequestId: string | null } | null> {
  const topic = visualApprovalTopic(nodeId);
  const approval = latest(
    (await store.listDecisionsForNode(nodeId)).filter(
      (d) =>
        d.status === "active" &&
        d.kind === "approval" &&
        d.byActor === "didi" &&
        scopeOf(d.scope).topicKey === topic,
    ),
  );
  const scope = approval ? scopeOf(approval.scope) : {};
  const { option, gateRequestId } = scope;
  if (typeof option !== "string" || !OPTION.test(option)) return null;
  return {
    option,
    gateRequestId: typeof gateRequestId === "string" ? gateRequestId : null,
  };
}

/**
 * The option Didi approved for the item: the `option` on Didi's latest active approval of the
 * item's visual-approval request, or null when none names one.
 */
export async function approvedOption(
  store: Pick<StoreOps, "listDecisionsForNode">,
  nodeId: string,
): Promise<string | null> {
  return (await approvedPick(store, nodeId))?.option ?? null;
}

/**
 * The option Didi approved with its folder and the commit it was captured at, for the Designer's
 * input (D-243 rule 3): Didi's approval names it and the runner's screenshot of it gives the rest.
 * Null when no approval names an option, or no screenshot of that option is recorded.
 */
export async function approvedOptionRecord(
  store: Pick<StoreOps, "listDecisionsForNode" | "listEvidence">,
  nodeId: string,
): Promise<ApprovedOption | null> {
  const name = await approvedOption(store, nodeId);
  if (!name) return null;
  const shot = latest(
    (await store.listEvidence({ nodeId, kind: "screenshot" })).filter(
      (e) => e.commitSha !== null && readOptionScreenshot(e.payload)?.option === name,
    ),
  );
  const payload = shot ? readOptionScreenshot(shot.payload) : null;
  if (!shot?.commitSha || !payload) return null;
  return { name, path: payload.path, commitSha: shot.commitSha };
}

/** One image a run is given, in order. The label is the runner's own text. */
export interface VisualImage {
  label: string;
  png: Uint8Array;
}

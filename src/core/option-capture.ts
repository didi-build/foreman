// Option capture (D-242, D-243 rule 2, N-70 point (3), O-88). The Designer commits two or three
// exploration options under `design/<area>/<feature>/options/<name>/` on the item's branch, and
// CI renders the option folders the pull request changes at its head into the `options` bundle
// (scripts/render-screenshots.ts, O-81). The runner, never an agent, then captures them: it
// reads that bundle at the head through the `ScreenshotBundles` port, records one `screenshot`
// evidence per option of the item's feature on the head commit, and opens one `visual_approval`
// request owned by Didi on the item's visual-approval topic (`visual-approval:<item id>`) that
// lists the option names (`payload.options`). Those are exactly what the readers already read:
// the approval form's Options field (src/core/approvals.ts), the Council's visual call
// (./visual-call.ts) and the approved option's record (`approvedOptionRecord`,
// ./visual-comparison.ts), which finds its folder and capture commit from this evidence.
//
// When it captures. The item is in the state the move guarded by `options_attached` leaves (In
// design exploration, from the contracts), its latest Designer run ended `success`, and the
// item's PR has a head (the newest `ci_run`). The PR's own option folders, from that `ci_run`'s
// `changedPaths`, name the item's feature: they must all lie in one feature folder, or capture
// refuses. Only the bundle's options in that feature's `options/` folder are kept, so another
// feature's folder in the bundle is ignored. A bundle from a PR that changes the screenshot
// pipeline, or whose changed paths are not recorded, is never read (D-279,
// ./screenshot-pipeline.ts). The manifest is read with the comparison's own strict reader, and
// every kept option's file must match the SHA-256 its manifest gives.
//
// How many options. The Designer's rule says two or three. Fewer than 2 kept options refuses
// (Didi would have nothing to choose between); more than the Council's visual call can show
// (`VISUAL_CALL_LIMITS.options`, 10) refuses too, so every request capture opens can be shown
// to both Didi and the Council. Between 4 and 10 is captured as it is.
//
// Option screens (ADR 0120 section 5, slice 3). Before the `options` bundle, capture reads the
// head's `screens` bundle (manifest version 2). When it holds screens in the item's feature's
// option folders, those are what Didi picks from, and the `options` bundle is not read: exactly 2
// options must have screens, or capture refuses (`screen_options_not_two`, the Designer's). It
// records one `screenshot` per option, screen and render: today's option fields, with the
// screen's PNG as the file and no regions, plus the screen id, the render's name, the raster
// fingerprint and the manifest's renderer (or null). The runner computes the fingerprint itself
// from the decoded PNG (`rasterFingerprint`, PNG decoding through the injected `png` port), after
// checking that the file matches the manifest's SHA-256 and decodes to its width and height; the
// manifest carries no fingerprint to trust. The request lists the 2 option names and links the
// run the `screens` bundle came from. A head with no `screens` bundle, or one whose screens are
// all under `screens/` or in another feature's option folders, is captured from the `options`
// bundle exactly as before. A `screens` bundle the port cannot read or whose manifest fails the
// strict reader refuses, since capture cannot tell whether it holds the item's screens.
//
// The write. In one transaction that reads the kill switch and dry run and locks the item first:
// the screenshots and the request, or nothing. A newer head supersedes an older open request on
// the topic (the library's one open request per topic, schema invariant 5); a repeat for the same
// head (`payload.captureCommitSha`) opens nothing, whatever that request's status, so an answered
// request is not asked again until the Designer pushes a new head. Evidence is append-only, and
// the readers take the latest screenshot per option name.
//
// The link (O-89, O-108). Until an inline private view exists (with M4.1's approval step), the
// request's question ends with a link to the GitHub Actions run whose `options` or `screens`
// artifact capture read, `https://github.com/<owner>/<repo>/actions/runs/<run id>`, so Didi can
// sign in to GitHub and download the screenshots. The run id comes from the bundle read itself
// (D-276) and must be a positive safe integer, and the repository name must match `REPOSITORY`;
// the link is built from those two parts only. The link is added whatever the repository's visibility: every
// project repository is public, and there the screenshots show nothing its public code does not
// (D-348). The link goes only into the request: never into a refusal, a result, evidence, a run's
// input or Linear.
//
// Refusals and waits write nothing, except that a refusal the Designer caused counts (O-89): too
// few or too many options, options of more than one feature, no option folder, a PR that
// changes the screenshot pipeline, or option screens in other than 2 options
// (`DESIGNER_REFUSALS`). Such a refusal adds one to the item's
// `failure` counter once per head and Designer run (src/core/failures.ts, D-293), as the contract's fallback says ("the
// failure counter goes up by one"), and the fix round that follows shows the Designer the
// refusal's fixed text (src/core/builder-runs.ts). The flows start that round
// (flows/lib/option-capture.ts). Every other refusal is not the Designer's and counts nothing.
// Refusals carry fixed text (`CAPTURE_REFUSAL_TEXT`) and never quote a file, a path, a URL or an
// id. Plain logic over an injected store, contracts, clock, id source, screenshot port and PNG
// reader (D-162).
import { createHash } from "node:crypto";

import type { Contracts, GuardRegistry } from "./contracts.ts";
import { createFailures, type FailureCount } from "./failures.ts";
import { REPOSITORY } from "./github.ts";
import { visualApprovalTopic } from "./guards/design.ts";
import { latest, readCiRun } from "./guards/evidence.ts";
import { optionFolderOf } from "./guards/options.ts";
import { createLibrary, type Clock, type IdSource } from "./library.ts";
import {
  MANIFEST_FIELDS,
  rasterFingerprint,
  readRenderer,
  type BundleKind,
  type Renderer,
  type ScreenOption,
  type ScreenShot,
} from "./screenshot-manifest.ts";
import {
  CHANGED_PATHS_UNKNOWN_REASON,
  SCREENSHOT_PIPELINE_REASON,
  screenshotPipelineAt,
} from "./screenshot-pipeline.ts";
import type { GateRequest, Json, Node, Run, Store, StoreOps } from "./store.ts";
import { VISUAL_CALL_LIMITS } from "./visual-call.ts";
import {
  optionScreenshotPayload,
  readOptionScreenshot,
  readScreenshotManifest,
  type OptionScreenshotPayload,
  type OptionShot,
  type PngCodec,
  type ScreenshotBundle,
  type ScreenshotBundles,
} from "./visual-comparison.ts";
import type { Raster } from "./visual-diff.ts";

/** The guard of the move into Waiting for Didi, whose evidence capture makes (contracts/machine-2). */
export const OPTIONS_GUARD = "options_attached";

/** The fewest options a request lists: Didi chooses between them (D-243 rule 2). */
export const MIN_CAPTURED_OPTIONS = 2;
/** The most: as many as the Council's visual call shows (./visual-call.ts). */
export const MAX_CAPTURED_OPTIONS = VISUAL_CALL_LIMITS.options;
/** How many options must have screens when the item's options are screens (ADR 0120 section 1). */
export const SCREEN_OPTIONS = 2;

/** The fixed question on every visual-approval request capture opens, before the link. */
export const VISUAL_APPROVAL_QUESTION =
  "The Designer's options for this item are ready. Approve one option, or Request changes or Reject with feedback.";

/** The words before the CI run link on the request's question (O-89). */
export const SCREENSHOTS_LINK_INTRO =
  "Sign in to GitHub and download the screenshots from this CI run's artifacts:";

/**
 * The link to CI's run on GitHub, built only from a repository name that matches `REPOSITORY`
 * and a positive safe integer run id; null otherwise (O-89).
 */
export function ciRunLink(repo: string, workflowRunId: unknown): string | null {
  if (!REPOSITORY.test(repo)) return null;
  if (
    typeof workflowRunId !== "number" ||
    !Number.isSafeInteger(workflowRunId) ||
    workflowRunId <= 0
  ) {
    return null;
  }
  return `https://github.com/${repo}/actions/runs/${workflowRunId}`;
}

/** The request's question: the fixed text, then the link to CI's run (O-89). */
export const visualApprovalQuestion = (link: string): string =>
  `${VISUAL_APPROVAL_QUESTION} ${SCREENSHOTS_LINK_INTRO} ${link}`;

export type CaptureRefusal =
  /** The PR changes the screenshot pipeline (D-279). */
  | "screenshot_pipeline_changed"
  /** The head's `ci_run` lists no changed paths, so the pipeline cannot be checked (D-279). */
  | "changed_paths_unknown"
  /** The PR changes no option folder. */
  | "no_option_folders"
  /** The PR changes option folders of more than one feature. */
  | "more_than_one_feature"
  /** The screenshot port failed to read the bundle. */
  | "bundle_unreadable"
  | "bundle_invalid"
  | "too_few_options"
  | "too_many_options"
  /** A kept option's file is missing from the bundle or does not match its SHA-256. */
  | "option_file_changed"
  /** The port failed to read the `screens` bundle, or its workflow run id is not valid. */
  | "screens_bundle_unreadable"
  /** The `screens` manifest fails the strict reader. */
  | "screens_bundle_invalid"
  /** The item's feature has option screens, but not in exactly `SCREEN_OPTIONS` options. */
  | "screen_options_not_two"
  /**
   * A kept screen's PNG is missing from the bundle, does not match its SHA-256, does not decode,
   * or does not decode to the manifest's width and height.
   */
  | "screen_file_changed";

/**
 * The refusals the Designer caused, which count one failure once per head and Designer run (D-293) and start a fix round
 * (O-89). The rest are CI's, GitHub's or the runner's and count nothing.
 */
export const DESIGNER_REFUSALS: readonly CaptureRefusal[] = [
  "screenshot_pipeline_changed",
  "no_option_folders",
  "more_than_one_feature",
  "too_few_options",
  "too_many_options",
  "screen_options_not_two",
];

/** The fixed text of each refusal. Never a file, a path or an id. */
export const CAPTURE_REFUSAL_TEXT: Readonly<Record<CaptureRefusal, string>> = {
  screenshot_pipeline_changed: SCREENSHOT_PIPELINE_REASON,
  changed_paths_unknown: CHANGED_PATHS_UNKNOWN_REASON,
  no_option_folders: "the pull request changes no exploration option folder",
  more_than_one_feature:
    "the pull request changes exploration options of more than one feature",
  bundle_unreadable: "CI's options screenshots could not be read",
  bundle_invalid: "CI's options screenshot manifest is not valid",
  too_few_options: `fewer than ${MIN_CAPTURED_OPTIONS} options were rendered for the item's feature`,
  too_many_options: `more than ${MAX_CAPTURED_OPTIONS} options were rendered for the item's feature`,
  option_file_changed: "an option's screenshot does not match CI's manifest",
  screens_bundle_unreadable: "CI's screens screenshots could not be read",
  screens_bundle_invalid: "CI's screens screenshot manifest is not valid",
  screen_options_not_two: `the item's feature needs exactly ${SCREEN_OPTIONS} options with screens, and CI rendered screens for another number of options`,
  screen_file_changed: "an option's screen image does not match CI's manifest",
};

export type CaptureStep =
  | {
      nodeId: string;
      step: "opened";
      gateRequestId: string;
      /** The older open request this one superseded, if any. */
      supersededId: string | null;
      headSha: string;
      options: string[];
      /** The Designer run whose report asks for the move into Waiting for Didi. */
      designerRunId: string;
    }
  | {
      nodeId: string;
      step: "already_captured";
      gateRequestId: string;
      /** Whether that request is still open. */
      open: boolean;
      designerRunId: string;
    }
  | {
      nodeId: string;
      step: "refused";
      reason: CaptureRefusal;
      text: string;
      /** A refusal the Designer caused: its count toward `failure`, once per head and Designer run (O-89, D-293). */
      failureCount?: FailureCount;
    }
  | {
      nodeId: string;
      step:
        | "no_item"
        | "not_exploring"
        | "no_designer_report"
        | "designer_running"
        | "no_head"
        /** No `options` bundle at the head yet: CI has not rendered it. Asked again later. */
        | "bundle_missing"
        /** The item moved, or its head changed, while the bundle was read. Asked again later. */
        | "changed_meanwhile"
        | "kill_switch"
        | "dry_run";
    };

export interface OptionCaptureOptions {
  store: Store;
  contracts: Contracts;
  guards: GuardRegistry;
  clock: Clock;
  ids: IdSource;
  screenshots: ScreenshotBundles;
  /** The PNG reader the screens' fingerprints are computed with (src/adapters/screenshots/png.ts). */
  png: Pick<PngCodec, "decode">;
}

const ACTOR_ID = "option_capture";

/** One `screenshot` row capture records on the head: its `ref` and payload. */
interface CapturedShot {
  ref: string;
  payload: { [key: string]: Json };
}

const isObject = (value: unknown): value is Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const { SHA256 } = MANIFEST_FIELDS.patterns;

const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/** The head commit a capture request was opened for (`payload.captureCommitSha`). */
export const captureCommitOf = (gate: GateRequest | undefined): string | null => {
  const sha = isObject(gate?.payload) ? gate.payload.captureCommitSha : undefined;
  return typeof sha === "string" ? sha : null;
};

/** The `ref` of one captured option's screenshot: one per head and option name. */
export const optionScreenshotRef = (headSha: string, option: string): string =>
  `runner:option_screenshot:${headSha}:${option}`;

/** A screen in an exploration option's folder, as the `screens` manifest lists it. */
export type OptionScreen = ScreenShot & { option: ScreenOption };

/**
 * Reads one bundle of the head through the screenshot port: the bundle, null when CI has not
 * saved it, or `unreadable` when the port throws. The screen lock reads the same way.
 */
export async function readScreenshotBundle(
  screenshots: ScreenshotBundles,
  repo: string,
  headSha: string,
  kind: BundleKind,
): Promise<ScreenshotBundle | null | "unreadable"> {
  try {
    return await screenshots.read(repo, headSha, kind);
  } catch {
    // A refused token or read is unreadable; any error is kept out of results.
    return "unreadable";
  }
}

/**
 * A screen's PNG decoded with the injected PNG reader, or null when the file is missing, does not
 * match the manifest's SHA-256, does not decode, or does not decode to the manifest's width and
 * height. The screen lock also compares the decoded pixels to show where a screen changed.
 */
export async function screenRaster(
  png: Pick<PngCodec, "decode">,
  bundle: ScreenshotBundle,
  shot: ScreenShot,
): Promise<Raster | null> {
  try {
    const bytes = await bundle.file(shot.file);
    if (bytes === null || sha256(bytes) !== shot.sha256) return null;
    const raster = png.decode(bytes);
    if (raster.width !== shot.width || raster.height !== shot.height) return null;
    return raster;
  } catch {
    return null;
  }
}

/**
 * The raster fingerprint of a screen's PNG, computed from the pixels the injected PNG reader
 * decodes, or null when the file is missing, does not match the manifest's SHA-256, does not
 * decode, or does not decode to the manifest's width and height. Capture and the screen lock
 * both compute it this way, so neither takes a fingerprint from the bundle.
 */
export async function screenFingerprint(
  png: Pick<PngCodec, "decode">,
  bundle: ScreenshotBundle,
  shot: ScreenShot,
): Promise<string | null> {
  const raster = await screenRaster(png, bundle, shot);
  try {
    return raster === null ? null : rasterFingerprint(raster);
  } catch {
    return null;
  }
}

/**
 * The `ref` of one render of one option's screen: one per head, option, screen and render. It
 * starts as the option's own ref does, so the due check finds either kind of capture.
 */
export const screenScreenshotRef = (headSha: string, shot: OptionScreen): string =>
  `${optionScreenshotRef(headSha, shot.option.name)}:${shot.screen}:${shot.render}`;

/**
 * The payload the runner records for one render of one option's screen (ADR 0120 section 5): an
 * option's fields as `readOptionScreenshot` reads them (./visual-comparison.ts), with the screen's
 * PNG as the file and no regions, plus the screen id, the render's name, the raster fingerprint
 * the runner computed from the decoded PNG, and the manifest's renderer, or null when it names none.
 */
export const screenScreenshotPayload = (
  shot: OptionScreen,
  fingerprint: string,
  renderer: Renderer | null,
): { [key: string]: Json } => ({
  source: "option",
  option: shot.option.name,
  path: shot.option.path,
  file: shot.file,
  sha256: shot.sha256,
  width: shot.width,
  height: shot.height,
  regions: [],
  screen: shot.screen,
  render: shot.render,
  fingerprint,
  renderer: renderer ? { image: renderer.image, browser: renderer.browser } : null,
});

/** One render of an option's screen as its `screenshot` row records it. */
export interface ScreenScreenshotPayload extends OptionScreenshotPayload {
  screen: string;
  render: string;
  fingerprint: string;
  renderer: Renderer | null;
}

/**
 * Reads the `screenshot` row of one render of an option's screen, or null when it is not one: an
 * option's fields as `readOptionScreenshot` reads them, plus the screen id and the render's name
 * (the values the `screens` manifest gave), a fingerprint of 64 hex characters, and the renderer,
 * well formed or null. The screen lock reads its baseline with it (./screen-lock.ts).
 */
export function readScreenScreenshot(payload: Json): ScreenScreenshotPayload | null {
  const option = readOptionScreenshot(payload);
  if (!option || !isObject(payload)) return null;
  const { screen, render, fingerprint, renderer } = payload;
  if (typeof screen !== "string" || screen === "") return null;
  if (typeof render !== "string" || render === "") return null;
  if (typeof fingerprint !== "string" || !SHA256.test(fingerprint)) return null;
  const read = renderer === null ? null : readRenderer(renderer);
  if (renderer !== null && read === null) return null;
  return { ...option, screen, render, fingerprint, renderer: read };
}

/**
 * The feature folder `design/<area>/<feature>` of each option folder among a PR's changed paths,
 * sorted and unique.
 */
export function featuresOf(changedPaths: readonly string[]): string[] {
  const features = changedPaths
    .map(optionFolderOf)
    .filter((f): f is string => f !== null)
    .map((folder) => folder.slice(0, folder.lastIndexOf("/options/")));
  return [...new Set(features)].sort();
}

/**
 * Which switch holds capture now, read as the library reads them: the kill switch is on only when
 * set to true, and dry run is on unless set to false, so a missing setting never acts for real.
 * The screen lock reads them the same way (./screen-lock.ts).
 */
export async function heldBy(
  ops: Pick<StoreOps, "getSetting">,
): Promise<"kill_switch" | "dry_run" | null> {
  if ((await ops.getSetting("kill_switch"))?.value === true) return "kill_switch";
  if ((await ops.getSetting("dry_run"))?.value !== false) return "dry_run";
  return null;
}

/** Why capture waits before it reads CI's bundle: a switch, or what the item lacks yet. */
export type CaptureWait =
  | "kill_switch"
  | "dry_run"
  | "no_item"
  | "not_exploring"
  | "no_designer_report"
  | "designer_running"
  | "no_head";

/** The only store reads capture's first checks make: settings, nodes, runs and evidence. */
export type CaptureReadOps = Pick<
  StoreOps,
  "getSetting" | "getNode" | "listRuns" | "listEvidence"
>;

/** The item, its latest Designer run and its PR head, or why capture waits. */
export type CaptureHead =
  { wait: CaptureWait } | { wait: null; node: Node; run: Run; headSha: string };

/** Whether a capture is due on an item now, and if not, why. */
export type CaptureDue =
  | { due: true; headSha: string }
  | { due: false; reason: CaptureWait | "already_captured" };

/**
 * What capture reads first, from settings, nodes, runs and evidence only: the switches, the item
 * in a capture state, its latest Designer run ended `success`, and its PR head. `capture` below
 * starts with `head`, and the ingest flow asks `due` after it records CI's end on a PR head,
 * before it captures (flows/lib/ingest-delivery.ts, O-101, O-128), so the two cannot drift. `due`
 * reads only settings, nodes, runs and evidence, which the receiver's role `factory_ingest` may
 * also read (migration 0020), where it ran before O-128: it takes a head as captured when
 * capture's own screenshots on it exist, which capture writes in the transaction that opens the
 * request for that head, instead of reading the request.
 */
export function createCaptureReads(contracts: Contracts) {
  /** The states and tracks capture works in: those the move guarded by `options_attached` leaves. */
  const moves = contracts.transitions.filter(
    (m) => !m.escalation && m.guards.includes(OPTIONS_GUARD),
  );
  const exploring = (node: Node): boolean =>
    moves.some(
      (m) =>
        m.from === node.state &&
        (!m.tracks || (node.track !== null && m.tracks.includes(node.track))),
    );

  /** The item's latest Designer run, or null. */
  async function designerRun(
    ops: Pick<StoreOps, "listRuns">,
    nodeId: string,
  ): Promise<Run | null> {
    return (
      latest((await ops.listRuns({ nodeId })).filter((r) => r.bot === "designer")) ??
      null
    );
  }

  async function head(ops: CaptureReadOps, nodeId: string): Promise<CaptureHead> {
    const held = await heldBy(ops);
    if (held) return { wait: held };
    const node = await ops.getNode(nodeId);
    if (!node) return { wait: "no_item" };
    if (!exploring(node)) return { wait: "not_exploring" };
    const run = await designerRun(ops, nodeId);
    if (!run) return { wait: "no_designer_report" };
    if (run.endedAt === null) return { wait: "designer_running" };
    if (run.outcome !== "success") return { wait: "no_designer_report" };
    const ci = latest(await ops.listEvidence({ nodeId, kind: "ci_run" }));
    const headSha = ci?.commitSha;
    if (!ci || !headSha) return { wait: "no_head" };
    return { wait: null, node, run, headSha };
  }

  return {
    exploring,
    /** The states capture works in, each once. */
    states: (): string[] => [...new Set(moves.map((m) => m.from))],
    designerRun,
    head,
    /** Whether capture would read CI's bundle at the item's head now (O-101). Writes nothing. */
    async due(ops: CaptureReadOps, nodeId: string): Promise<CaptureDue> {
      const read = await head(ops, nodeId);
      if (read.wait !== null) return { due: false, reason: read.wait };
      const prefix = optionScreenshotRef(read.headSha, "");
      const shots = await ops.listEvidence({
        nodeId,
        kind: "screenshot",
        commitSha: read.headSha,
      });
      if (shots.some((s) => s.recordedBy === "runner" && s.ref.startsWith(prefix))) {
        return { due: false, reason: "already_captured" };
      }
      return { due: true, headSha: read.headSha };
    },
  };
}

export function createOptionCaptures(options: OptionCaptureOptions) {
  const { store, contracts, clock, ids, screenshots, png } = options;
  const library = createLibrary(options);
  const failures = createFailures(options);
  const reads = createCaptureReads(contracts);
  const { exploring, designerRun } = reads;

  /** The newest request on the item's visual-approval topic, whatever its status. */
  async function newestRequest(
    ops: StoreOps,
    node: Node,
  ): Promise<GateRequest | undefined> {
    const requests = await ops.listGateRequests(
      node.projectId,
      visualApprovalTopic(node.id),
    );
    return [...requests].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    )[0];
  }

  const refuse = (nodeId: string, reason: CaptureRefusal): CaptureStep => ({
    nodeId,
    step: "refused",
    reason,
    text: CAPTURE_REFUSAL_TEXT[reason],
  });

  /**
   * A refusal the Designer caused: counted once per head and Designer run toward `failure`, with the Designer
   * run the capture was for, then the escalation asked for (src/core/failures.ts, O-89).
   */
  async function refuseDesigner(
    nodeId: string,
    reason: CaptureRefusal,
    run: Run,
    headSha: string,
  ): Promise<CaptureStep> {
    const failureCount = await failures.captureRefused(run.id, headSha, reason, [
      OPTIONS_GUARD,
    ]);
    return {
      nodeId,
      step: "refused",
      reason,
      text: CAPTURE_REFUSAL_TEXT[reason],
      failureCount,
    };
  }

  const readBundle = (repo: string, headSha: string, kind: BundleKind) =>
    readScreenshotBundle(screenshots, repo, headSha, kind);

  async function fileMatches(bundle: ScreenshotBundle, shot: OptionShot) {
    try {
      const bytes = await bundle.file(shot.file);
      return bytes !== null && sha256(bytes) === shot.sha256;
    } catch {
      return false;
    }
  }

  /**
   * The head's screens in the item's feature's option folders, sorted by option, screen and
   * render: `none` when there is no `screens` bundle or it holds no such screen, so capture reads
   * the `options` bundle as before.
   */
  async function featureScreens(
    repo: string,
    headSha: string,
    feature: string,
  ): Promise<
    | { read: "none" }
    | { read: "refused"; reason: CaptureRefusal }
    | {
        read: "kept";
        bundle: ScreenshotBundle;
        renderer: Renderer | null;
        shots: OptionScreen[];
      }
  > {
    const bundle = await readBundle(repo, headSha, "screens");
    if (bundle === "unreadable") {
      return { read: "refused", reason: "screens_bundle_unreadable" };
    }
    if (bundle === null) return { read: "none" };
    const read = readScreenshotManifest(bundle.manifest, headSha, "screens");
    if ("problem" in read || read.manifest.kind !== "screens") {
      return { read: "refused", reason: "screens_bundle_invalid" };
    }
    const key = (s: OptionScreen) => `${s.option.name}\n${s.screen}\n${s.render}`;
    const shots = read.manifest.screens
      .filter(
        (s): s is OptionScreen =>
          s.option !== null && s.option.path === `${feature}/options/${s.option.name}`,
      )
      .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    if (shots.length === 0) return { read: "none" };
    return { read: "kept", bundle, renderer: read.manifest.renderer ?? null, shots };
  }

  /** The screens' rows, or null when any screen's PNG does not check out (`screen_file_changed`). */
  async function screenRows(
    bundle: ScreenshotBundle,
    shots: readonly OptionScreen[],
    renderer: Renderer | null,
    headSha: string,
  ): Promise<CapturedShot[] | null> {
    const rows: CapturedShot[] = [];
    for (const shot of shots) {
      const fingerprint = await screenFingerprint(png, bundle, shot);
      if (fingerprint === null) return null;
      rows.push({
        ref: screenScreenshotRef(headSha, shot),
        payload: screenScreenshotPayload(shot, fingerprint, renderer),
      });
    }
    return rows;
  }

  /**
   * Records the captured screenshots and opens Didi's request for the head, in one transaction
   * that reads the switches and locks the item first, or says why not.
   */
  function record(
    capture: { nodeId: string; run: Run; headSha: string },
    rows: readonly CapturedShot[],
    names: string[],
    link: string,
  ): Promise<CaptureStep> {
    const { nodeId, run, headSha } = capture;
    return store.transaction(async (tx): Promise<CaptureStep> => {
      const held = await heldBy(tx);
      if (held) return { nodeId, step: held };
      const locked = await tx.getNodeForUpdate(nodeId);
      if (!locked || !exploring(locked)) return { nodeId, step: "changed_meanwhile" };
      const nowHead = latest(await tx.listEvidence({ nodeId, kind: "ci_run" }));
      const latestRun = await designerRun(tx, nodeId);
      if (nowHead?.commitSha !== headSha || latestRun?.id !== run.id) {
        return { nodeId, step: "changed_meanwhile" };
      }
      const again = await newestRequest(tx, locked);
      if (again && captureCommitOf(again) === headSha) {
        return {
          nodeId,
          step: "already_captured",
          gateRequestId: again.id,
          open: again.status === "open",
          designerRunId: run.id,
        };
      }
      const at = clock.now();
      for (const row of rows) {
        await tx.insertEvidence({
          id: ids.next(),
          nodeId,
          runId: run.id,
          kind: "screenshot",
          ref: row.ref,
          commitSha: headSha,
          payload: row.payload,
          recordedBy: "runner",
          recordedAt: at,
          supersedesId: null,
        });
      }
      const open = await tx.findOpenGateRequest(
        locked.projectId,
        visualApprovalTopic(nodeId),
      );
      const request = await library.openGateRequestWith(tx, {
        projectId: locked.projectId,
        nodeId,
        topicKey: visualApprovalTopic(nodeId),
        kind: "visual_approval",
        owner: "didi",
        blocking: true,
        payload: {
          question: visualApprovalQuestion(link),
          options: names,
          captureCommitSha: headSha,
          openedBy: ACTOR_ID,
        },
      });
      return {
        nodeId,
        step: "opened",
        gateRequestId: request.id,
        supersededId: open?.id ?? null,
        headSha,
        options: names,
        designerRunId: run.id,
      };
    });
  }

  return {
    /** Design items in a capture state: the ones the reconcile pass looks at. */
    async pending(): Promise<string[]> {
      const nodes = (
        await Promise.all(reads.states().map((state) => store.listNodes({ state })))
      ).flat();
      return nodes.filter(exploring).map((n) => n.id);
    },

    /**
     * Captures the options at the item's PR head and opens Didi's request, or says why not.
     * Repeating it for the same head writes nothing more.
     */
    async capture(nodeId: string): Promise<CaptureStep> {
      const first = await reads.head(store, nodeId);
      if (first.wait !== null) return { nodeId, step: first.wait };
      const { node, run, headSha } = first;
      const project = await store.getProject(node.projectId);
      if (!project) return { nodeId, step: "no_item" };

      const newest = await newestRequest(store, node);
      if (newest && captureCommitOf(newest) === headSha) {
        return {
          nodeId,
          step: "already_captured",
          gateRequestId: newest.id,
          open: newest.status === "open",
          designerRunId: run.id,
        };
      }

      // D-279: a bundle from a PR that changes how bundles are made is never read.
      const pipeline = await screenshotPipelineAt(store, nodeId, headSha);
      if (!pipeline.trusted) {
        return DESIGNER_REFUSALS.includes(pipeline.reason)
          ? refuseDesigner(nodeId, pipeline.reason, run, headSha)
          : refuse(nodeId, pipeline.reason);
      }
      // The same `ci_run` the pipeline check read, so its changed paths are recorded.
      const ciAtHead = latest(
        await store.listEvidence({ nodeId, kind: "ci_run", commitSha: headSha }),
      );
      const changedPaths =
        (ciAtHead && readCiRun(ciAtHead.payload)?.changedPaths) ?? [];
      const features = featuresOf(changedPaths);
      if (features.length === 0) {
        return refuseDesigner(nodeId, "no_option_folders", run, headSha);
      }
      if (features.length > 1) {
        return refuseDesigner(nodeId, "more_than_one_feature", run, headSha);
      }
      const feature = features[0] as string;

      // ADR 0120 slice 3: the item's option screens, when the head's `screens` bundle has them.
      const screens = await featureScreens(project.repo, headSha, feature);
      if (screens.read === "refused") return refuse(nodeId, screens.reason);
      if (screens.read === "kept") {
        const names = [...new Set(screens.shots.map((s) => s.option.name))];
        if (names.length !== SCREEN_OPTIONS) {
          return refuseDesigner(nodeId, "screen_options_not_two", run, headSha);
        }
        const { bundle, shots, renderer } = screens;
        const rows = await screenRows(bundle, shots, renderer, headSha);
        if (rows === null) return refuse(nodeId, "screen_file_changed");
        // O-89: the run the `screens` bundle came from, checked as below.
        const link = ciRunLink(project.repo, bundle.workflowRunId);
        if (link === null) return refuse(nodeId, "screens_bundle_unreadable");
        return record({ nodeId, run, headSha }, rows, names, link);
      }

      const bundle = await readBundle(project.repo, headSha, "options");
      if (bundle === "unreadable") return refuse(nodeId, "bundle_unreadable");
      if (bundle === null) return { nodeId, step: "bundle_missing" };
      const read = readScreenshotManifest(bundle.manifest, headSha, "options");
      if ("problem" in read || read.manifest.kind !== "options") {
        return refuse(nodeId, "bundle_invalid");
      }
      const kept = read.manifest.options.filter(
        (o) => o.path === `${feature}/options/${o.option}`,
      );
      if (kept.length < MIN_CAPTURED_OPTIONS) {
        return refuseDesigner(nodeId, "too_few_options", run, headSha);
      }
      if (kept.length > MAX_CAPTURED_OPTIONS) {
        return refuseDesigner(nodeId, "too_many_options", run, headSha);
      }
      for (const shot of kept) {
        if (!(await fileMatches(bundle, shot))) {
          return refuse(nodeId, "option_file_changed");
        }
      }
      // O-89: the run the bundle came from, checked. Linked on any repository (D-348, O-108).
      const link = ciRunLink(project.repo, bundle.workflowRunId);
      if (link === null) return refuse(nodeId, "bundle_unreadable");

      const rows = kept.map((shot) => ({
        ref: optionScreenshotRef(headSha, shot.option),
        payload: optionScreenshotPayload(shot),
      }));
      return record(
        { nodeId, run, headSha },
        rows,
        kept.map((o) => o.option),
        link,
      );
    },
  };
}

export type OptionCaptures = ReturnType<typeof createOptionCaptures>;

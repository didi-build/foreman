// The screen lock (ADR 0120 sections 5 and 6, slice 4, D-546). Didi approves built screens, and
// the runner, in plain code with no model, checks at each later head that CI drew every approved
// screen again pixel for pixel. It records the result as the head's `visual_comparison`, in the
// shape the merge guard, QA's fail move and the escalation count already read (docs/guards.md).
//
// The baseline. Didi's latest active approval on the item's visual-approval topic names the
// option (`scope.option`) and the request it answered (`scope.gateRequestId`), and that request
// names the head it was opened for (`payload.captureCommitSha`, ADR 0120 section 6.4). The
// baseline is the approved option's runner `screenshot` rows on that commit that carry a
// `screen`, the latest per `ref`, each read with `readScreenScreenshot` (./option-capture.ts):
// the screen id, the render's name, the size, the fingerprint option capture computed and the
// renderer. When the approved option has no such row, which is every item whose options are
// pages, the lock does nothing at all (`no_locked_screens`): it reads no bundle and writes nothing.
//
// When. For a design item in a state whose move needs `visual_comparison` evidence (from the
// contracts: Finishing design and In QA review, ADR 0120 slice 5b, D-550), at its head
// (the newest `ci_run`), once per head: after the ingest flow records CI's end on that head and
// before it asks for the advance (flows/lib/ingest-delivery.ts), and in the reconcile flow's live
// passes as the backstop (flows/lib/screen-locks.ts).
//
// The check. The head's `screens` bundle is read with the strict reader. For each locked screen
// and render the bundle must hold exactly one render of that screen id and render name, in the
// approved option's folder (before the Designer moves it) or under `screens/` (after); renders in
// any other option folder are not looked at. Its PNG must match the manifest's SHA-256 and decode,
// with the injected PNG reader, to the manifest's width and height, and the runner computes its
// fingerprint from the decoded pixels, as capture does; the manifest carries none. A render
// passes when its width, height and fingerprint equal the baseline's. No threshold. The record:
// one `visual_comparison` per head, `method: "pixel_exact"`, naming no run, with one entry per
// locked screen and render (component: the screen id; variant: the render's name), each `match`
// or `differs`. A `differs` entry has one finding with fixed text (not rendered, another size,
// other pixels), so a lock that differs is a QA fail as D-252 has it.
//
// The changed area (ADR 0120 section 6.6, D-550). When a render has other pixels at the same
// size, the lock also reads the approved option's `screens` bundle at the capture commit, while
// GitHub still holds it, takes that render (its fingerprint must be the baseline's), and compares
// the two images in place, pixel by pixel (./visual-diff.ts). The entry then carries
// `changedArea`: the box around every pixel that differs, in pixels of the approved image.
// Numbers only. When that bundle cannot be read, or the images cannot be compared, the entry has
// no area; the lock's result does not depend on it. The Designer's fix round names it
// (./task-input.ts).
//
// What the lock saw (ADR 0121). `see` takes the same step as `lock` and records the same row, and
// also hands back, in memory only, what the comment on the pull request shows: each locked screen
// and render with its finding, and for one that differs the head's checked image and the approved
// one (read from the same capture commit's bundle, for another size or a missing render too).
// `lock` reads nothing more than before. ./screen-lock-report.ts posts it.
//
// Refusals record nothing and carry fixed text that never quotes a path, a URL or an id: a pull
// request that changes the screenshot pipeline or whose changed paths are not recorded (D-279,
// before any bundle is read), a bundle the port cannot read, a manifest that fails the strict
// reader, a renderer not known on both sides (no renderer, or no pinned image) or not the same in
// image and browser (ADR 0120 sections 6.2 and 6.5), a locked screen rendered more than once, a
// PNG that does not check out, and a baseline row that cannot be read. No `screens` bundle yet
// waits. The write is one transaction that reads the kill switch and dry run and locks the item
// first, as capture's does. Plain logic over an injected store, contracts, clock, id source,
// screenshot port and PNG reader (D-162).
import type { Contracts } from "./contracts.ts";
import { visualApprovalTopic } from "./guards/design.ts";
import { latest } from "./guards/evidence.ts";
import type { Clock, IdSource } from "./library.ts";
import {
  CAPTURE_REFUSAL_TEXT,
  captureCommitOf,
  heldBy,
  readScreenScreenshot,
  readScreenshotBundle,
  screenRaster,
} from "./option-capture.ts";
import {
  rasterFingerprint,
  type Renderer,
  type ScreenShot,
} from "./screenshot-manifest.ts";
import {
  CHANGED_PATHS_UNKNOWN_REASON,
  SCREENSHOT_PIPELINE_REASON,
  screenshotPipelineAt,
} from "./screenshot-pipeline.ts";
import type { Evidence, Json, Node, Store, StoreOps } from "./store.ts";
import {
  approvedPick,
  readScreenshotManifest,
  type PngCodec,
  type ScreenshotBundle,
  type ScreenshotBundles,
} from "./visual-comparison.ts";
import { changedBox, type Raster, type Region } from "./visual-diff.ts";

/** The lock's `visual_comparison` method (ADR 0120 section 5). */
export const PIXEL_EXACT = "pixel_exact";

/** The evidence kind whose moves the lock records for, and which it records. */
const LOCK_KIND = "visual_comparison";

/** The `ref` of the lock's record on a head: one per head. */
export const screenLockRef = (headSha: string): string =>
  `runner:screen_lock:${headSha}`;

export type LockRefusal =
  /** The PR changes the screenshot pipeline (D-279). */
  | "screenshot_pipeline_changed"
  /** The head's `ci_run` lists no changed paths, so the pipeline cannot be checked (D-279). */
  | "changed_paths_unknown"
  /** The screenshot port failed to read the head's `screens` bundle. */
  | "bundle_unreadable"
  /** The `screens` manifest fails the strict reader. */
  | "bundle_invalid"
  /** A baseline row of the approved option's screens cannot be read. */
  | "baseline_invalid"
  /** The baseline or the head names no renderer, or one without a pinned image. */
  | "renderer_unknown"
  /** The head's renderer differs from the baseline's in image or browser. */
  | "renderer_changed"
  /** A locked screen and render is in the bundle more than once where the lock looks. */
  | "screen_rendered_twice"
  /** A found render's PNG is missing, does not match its SHA-256, or decodes to another size. */
  | "screen_file_changed";

/** The fixed text of each refusal. Never a file, a path, a URL or an id. */
export const LOCK_REFUSAL_TEXT: Readonly<Record<LockRefusal, string>> = {
  screenshot_pipeline_changed: SCREENSHOT_PIPELINE_REASON,
  changed_paths_unknown: CHANGED_PATHS_UNKNOWN_REASON,
  bundle_unreadable: CAPTURE_REFUSAL_TEXT.screens_bundle_unreadable,
  bundle_invalid: CAPTURE_REFUSAL_TEXT.screens_bundle_invalid,
  baseline_invalid: "the approved screens' records cannot be read",
  renderer_unknown:
    "the approved screens or the head's screens name no pinned renderer, so the lock cannot tell they were drawn alike",
  renderer_changed:
    "the head's screens were drawn by another renderer than the approved screens",
  screen_rendered_twice: "an approved screen is rendered more than once at the head",
  screen_file_changed: "a screen image does not match CI's manifest",
};

/** Why a locked render differs at the head. */
export type LockDifference = "not_rendered" | "size_differs" | "pixels_differ";

/** The fixed finding of each difference, recorded as the entry's one finding. */
export const LOCK_FINDING_TEXT: Readonly<Record<LockDifference, string>> = {
  not_rendered:
    "The head renders no image of this approved screen at this render, neither in the approved option's folder nor in the screens folder.",
  size_differs:
    "The head's image of this approved screen has another width or height than the approved image.",
  pixels_differ:
    "The head's image of this approved screen differs from the approved image in at least one pixel.",
};

/** One locked screen and render: what the baseline row recorded. */
export interface LockedScreen {
  screen: string;
  render: string;
  width: number;
  height: number;
  fingerprint: string;
  renderer: Renderer | null;
}

/** The approved option's screens at the commit Didi's request was opened for. */
export interface LockBaseline {
  option: string;
  /** The option's folder, `design/<area>/<feature>/options/<name>`. */
  path: string;
  captureCommitSha: string;
  /** Sorted by screen id, then render. */
  screens: LockedScreen[];
}

export type ScreenLockStep =
  | {
      nodeId: string;
      step: "recorded";
      evidenceId: string;
      headSha: string;
      outcome: "match" | "differs";
    }
  | { nodeId: string; step: "refused"; reason: LockRefusal; text: string }
  | {
      nodeId: string;
      step:
        | "no_item"
        /** Not a design item in a state whose move reads `visual_comparison`. */
        | "not_locking"
        /** No `ci_run` names a head yet. */
        | "no_head"
        /** The approved option has no screen rows (or no option is approved): nothing to lock. */
        | "no_locked_screens"
        /** The lock is recorded on the head already. */
        | "already_recorded"
        /** CI has not uploaded the head's `screens` bundle (yet). Asked again later. */
        | "bundle_missing"
        /** The item moved, or its head changed, while the bundle was read. Asked again later. */
        | "changed_meanwhile"
        | "kill_switch"
        | "dry_run";
    };

/**
 * One locked screen and render as the lock saw it at the head (ADR 0121). Held in memory for the
 * comment on the pull request; never recorded.
 */
export interface SeenScreen {
  screen: string;
  render: string;
  /** Null when it matches. */
  difference: LockDifference | null;
  /** The changed area the record carries, for other pixels. */
  changedArea: Region | null;
  /** The head's image, checked against CI's manifest; null when it matches or is not rendered. */
  head: Raster | null;
  /**
   * The approved image from the capture commit's bundle, checked against the baseline's
   * fingerprint; null when it matches, or when GitHub no longer keeps it or it cannot be read.
   */
  approved: Raster | null;
}

/** What the lock saw at a head it checked: a recorded result, or a refusal with no screens. */
export interface LockSight {
  headSha: string;
  /** The project's repository, `didi-build/<name>`. */
  repo: string;
  /** Each locked screen and render in the baseline's order; empty for a refusal. */
  screens: SeenScreen[];
}

/** A lock step and, for a recorded result or a refusal, what the lock saw. */
export interface SeenLockStep {
  step: ScreenLockStep;
  sight: LockSight | null;
}

/** The only store reads the lock's first checks make. */
export type LockReadOps = Pick<
  StoreOps,
  "getSetting" | "getNode" | "listEvidence" | "listDecisionsForNode" | "getGateRequest"
>;

export interface ScreenLocksOptions {
  store: Store;
  contracts: Contracts;
  clock: Clock;
  ids: IdSource;
  screenshots: ScreenshotBundles;
  /** The PNG reader the fingerprints are computed with (src/adapters/screenshots/png.ts). */
  png: Pick<PngCodec, "decode">;
}

const isObject = (value: Json): value is { [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const byScreen = (a: LockedScreen, b: LockedScreen): number => {
  const key = (s: LockedScreen) => `${s.screen}\n${s.render}`;
  return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
};

/**
 * The approved option's locked screens, or null when no approval names an option whose capture
 * recorded screens, or `invalid` when a row of those screens cannot be read. Reads only.
 */
export async function lockBaseline(
  ops: Pick<StoreOps, "listDecisionsForNode" | "getGateRequest" | "listEvidence">,
  nodeId: string,
): Promise<LockBaseline | null | "invalid"> {
  const pick = await approvedPick(ops, nodeId);
  if (!pick?.gateRequestId) return null;
  const request = await ops.getGateRequest(pick.gateRequestId);
  if (request?.nodeId !== nodeId || request.topicKey !== visualApprovalTopic(nodeId)) {
    return null;
  }
  const captureCommitSha = captureCommitOf(request);
  if (!captureCommitSha) return null;
  // The latest row per ref, as the readers take the latest screenshot (evidence is append-only).
  const rows = new Map<string, Evidence>();
  for (const row of await ops.listEvidence({
    nodeId,
    kind: "screenshot",
    commitSha: captureCommitSha,
  })) {
    const payload = row.payload;
    if (row.recordedBy !== "runner" || !isObject(payload)) continue;
    if (!Object.hasOwn(payload, "screen") || payload.option !== pick.option) continue;
    rows.set(row.ref, row);
  }
  if (rows.size === 0) return null;
  const screens: LockedScreen[] = [];
  let path: string | null = null;
  for (const row of rows.values()) {
    const read = readScreenScreenshot(row.payload);
    if (!read || (path !== null && read.path !== path)) return "invalid";
    path = read.path;
    const { screen, render, width, height, fingerprint, renderer } = read;
    screens.push({ screen, render, width, height, fingerprint, renderer });
  }
  if (new Set(screens.map((s) => `${s.screen}\n${s.render}`)).size !== screens.length) {
    return "invalid";
  }
  return {
    option: pick.option,
    path: path as string,
    captureCommitSha,
    screens: screens.sort(byScreen),
  };
}

/** A renderer the lock can compare: named, with CI's pinned image (ADR 0120 section 6.2). */
const pinned = (renderer: Renderer | null | undefined): renderer is Renderer =>
  renderer !== null && renderer !== undefined && renderer.image !== null;

/** One entry of the record: a locked screen and render, and how it compares at the head. */
function entry(
  locked: LockedScreen,
  difference: LockDifference | null,
  changedArea: Region | null = null,
): Json {
  return {
    component: locked.screen,
    variant: locked.render,
    result: difference === null ? "match" : "differs",
    findings:
      difference === null
        ? []
        : [{ what: LOCK_FINDING_TEXT[difference], specLine: "" }],
    ...(changedArea === null ? {} : { changedArea: { ...changedArea } }),
  };
}

/**
 * Where two images of one size differ: the box around every pixel that differs, in pixels of the
 * approved image (./visual-diff.ts), or null when none differs or they cannot be compared.
 */
export function changedAreaOf(approved: Raster, built: Raster): Region | null {
  try {
    return changedBox(approved, built);
  } catch {
    return null;
  }
}

export function createScreenLocks(options: ScreenLocksOptions) {
  const { store, contracts, clock, ids, screenshots, png } = options;
  /** The moves whose guards read `visual_comparison`: the lock records in their states. */
  const moves = contracts.transitions.filter(
    (m) =>
      !m.escalation &&
      (m.evidence ?? []).includes(LOCK_KIND) &&
      (!m.tracks || m.tracks.includes("design")),
  );
  const locking = (node: Node): boolean =>
    node.track === "design" && moves.some((m) => m.from === node.state);

  /** Whether the lock's record is on the head already. */
  const recordedOn = async (
    ops: Pick<StoreOps, "listEvidence">,
    nodeId: string,
    headSha: string,
  ): Promise<boolean> =>
    (await ops.listEvidence({ nodeId, kind: LOCK_KIND, commitSha: headSha })).some(
      (e) => e.recordedBy === "runner" && e.ref === screenLockRef(headSha),
    );

  type Wait = Exclude<
    ScreenLockStep["step"],
    "recorded" | "refused" | "bundle_missing" | "changed_meanwhile"
  >;

  /** The item, its head and its baseline when the lock is due, or why it waits. Reads only. */
  async function first(
    ops: LockReadOps,
    nodeId: string,
  ): Promise<
    | { wait: Wait }
    | { wait: null; node: Node; headSha: string; baseline: LockBaseline | "invalid" }
  > {
    const held = await heldBy(ops);
    if (held) return { wait: held };
    const node = await ops.getNode(nodeId);
    if (!node) return { wait: "no_item" };
    if (!locking(node)) return { wait: "not_locking" };
    const headSha = latest(
      await ops.listEvidence({ nodeId, kind: "ci_run" }),
    )?.commitSha;
    if (!headSha) return { wait: "no_head" };
    const baseline = await lockBaseline(ops, nodeId);
    if (baseline === null) return { wait: "no_locked_screens" };
    if (await recordedOn(ops, nodeId, headSha)) return { wait: "already_recorded" };
    return { wait: null, node, headSha, baseline };
  }

  const refuse = (nodeId: string, reason: LockRefusal): ScreenLockStep => ({
    nodeId,
    step: "refused",
    reason,
    text: LOCK_REFUSAL_TEXT[reason],
  });

  /**
   * The head's renders of the locked screens compared with the baseline, or why not. With `see`,
   * also what the comment shows of each render that differs, the approved image read for every
   * difference; without it, nothing is read that the record does not need.
   */
  async function check(
    repo: string,
    nodeId: string,
    headSha: string,
    baseline: LockBaseline,
    see: boolean,
  ): Promise<
    | { refused: LockRefusal }
    | { wait: "bundle_missing" }
    | { entries: Json[]; pass: boolean; seen: SeenScreen[] }
  > {
    // D-279: a bundle from a PR that changes how bundles are made is never read.
    const pipeline = await screenshotPipelineAt(store, nodeId, headSha);
    if (!pipeline.trusted) return { refused: pipeline.reason };
    const bundle = await readScreenshotBundle(screenshots, repo, headSha, "screens");
    if (bundle === "unreadable") return { refused: "bundle_unreadable" };
    if (bundle === null) return { wait: "bundle_missing" };
    const read = readScreenshotManifest(bundle.manifest, headSha, "screens");
    if ("problem" in read || read.manifest.kind !== "screens") {
      return { refused: "bundle_invalid" };
    }
    const { screens: shots, renderer } = read.manifest;
    for (const locked of baseline.screens) {
      if (!pinned(locked.renderer) || !pinned(renderer)) {
        return { refused: "renderer_unknown" };
      }
      if (
        locked.renderer.image !== renderer.image ||
        locked.renderer.browser !== renderer.browser
      ) {
        return { refused: "renderer_changed" };
      }
    }
    // Where the lock looks: the approved option's folder, and `screens/` (option null).
    const found = baseline.screens.map((locked) =>
      shots.filter(
        (s) =>
          s.screen === locked.screen &&
          s.render === locked.render &&
          (s.option === null || s.option.path === baseline.path),
      ),
    );
    if (found.some((shots) => shots.length > 1)) {
      return { refused: "screen_rendered_twice" };
    }
    // The approved images, read only when a render has other pixels (section 6.6): null when
    // the capture commit's bundle is gone or cannot be read.
    let approvedShots: Promise<{
      bundle: ScreenshotBundle;
      shots: ScreenShot[];
    } | null> | null = null;
    const approvedImages = () =>
      (approvedShots ??= (async () => {
        const captured = await readScreenshotBundle(
          screenshots,
          repo,
          baseline.captureCommitSha,
          "screens",
        );
        if (captured === null || captured === "unreadable") return null;
        const manifest = readScreenshotManifest(
          captured.manifest,
          baseline.captureCommitSha,
          "screens",
        );
        if ("problem" in manifest || manifest.manifest.kind !== "screens") return null;
        return { bundle: captured, shots: manifest.manifest.screens };
      })().catch(() => null));
    const approvedRaster = async (locked: LockedScreen): Promise<Raster | null> => {
      const images = await approvedImages();
      if (!images) return null;
      const shots = images.shots.filter(
        (s) =>
          s.screen === locked.screen &&
          s.render === locked.render &&
          s.option?.path === baseline.path,
      );
      if (shots.length !== 1) return null;
      const raster = await screenRaster(png, images.bundle, shots[0] as ScreenShot);
      return raster !== null && rasterFingerprint(raster) === locked.fingerprint
        ? raster
        : null;
    };
    const entries: Json[] = [];
    const seen: SeenScreen[] = [];
    let pass = true;
    for (const [i, locked] of baseline.screens.entries()) {
      const shot: ScreenShot | undefined = found[i]?.[0];
      let difference: LockDifference | null = null;
      let area: Region | null = null;
      let head: Raster | null = null;
      let approved: Raster | null = null;
      if (!shot) {
        difference = "not_rendered";
      } else {
        const raster = await screenRaster(png, bundle, shot);
        if (raster === null) return { refused: "screen_file_changed" };
        if (shot.width !== locked.width || shot.height !== locked.height) {
          difference = "size_differs";
          head = raster;
        } else if (rasterFingerprint(raster) !== locked.fingerprint) {
          difference = "pixels_differ";
          head = raster;
          approved = await approvedRaster(locked);
          area = approved === null ? null : changedAreaOf(approved, raster);
        }
      }
      if (difference !== null) pass = false;
      entries.push(entry(locked, difference, area));
      if (see && difference !== null && difference !== "pixels_differ") {
        approved = await approvedRaster(locked);
      }
      seen.push({
        screen: locked.screen,
        render: locked.render,
        difference,
        changedArea: area,
        head: see ? head : null,
        approved: see ? approved : null,
      });
    }
    return { entries, pass, seen };
  }

  /** Records the lock on the head in one transaction that reads the switches, item locked. */
  function record(
    nodeId: string,
    headSha: string,
    payload: { [key: string]: Json },
    outcome: "match" | "differs",
  ): Promise<ScreenLockStep> {
    return store.transaction(async (tx): Promise<ScreenLockStep> => {
      const held = await heldBy(tx);
      if (held) return { nodeId, step: held };
      const locked = await tx.getNodeForUpdate(nodeId);
      if (!locked || !locking(locked)) return { nodeId, step: "changed_meanwhile" };
      const nowHead = latest(await tx.listEvidence({ nodeId, kind: "ci_run" }));
      if (nowHead?.commitSha !== headSha) return { nodeId, step: "changed_meanwhile" };
      if (await recordedOn(tx, nodeId, headSha)) {
        return { nodeId, step: "already_recorded" };
      }
      const evidenceId = ids.next();
      await tx.insertEvidence({
        id: evidenceId,
        nodeId,
        runId: null,
        kind: LOCK_KIND,
        ref: screenLockRef(headSha),
        commitSha: headSha,
        payload,
        recordedBy: "runner",
        recordedAt: clock.now(),
        supersedesId: null,
      });
      return { nodeId, step: "recorded", evidenceId, headSha, outcome };
    });
  }

  /** The lock's step, and with `see` what it saw at a head it recorded or refused. */
  async function run(nodeId: string, see: boolean): Promise<SeenLockStep> {
    const at = await first(store, nodeId);
    if (at.wait !== null) return { step: { nodeId, step: at.wait }, sight: null };
    const { node, headSha, baseline } = at;
    const sight = (repo: string, screens: SeenScreen[]): LockSight | null =>
      see ? { headSha, repo, screens } : null;
    if (baseline === "invalid") {
      const step = refuse(nodeId, "baseline_invalid");
      const project = see ? await store.getProject(node.projectId) : null;
      return { step, sight: project ? sight(project.repo, []) : null };
    }
    const project = await store.getProject(node.projectId);
    if (!project) return { step: { nodeId, step: "no_item" }, sight: null };
    const checked = await check(project.repo, nodeId, headSha, baseline, see);
    if ("refused" in checked) {
      return { step: refuse(nodeId, checked.refused), sight: sight(project.repo, []) };
    }
    if ("wait" in checked) return { step: { nodeId, step: checked.wait }, sight: null };
    const outcome = checked.pass ? "match" : "differs";
    const step = await record(
      nodeId,
      headSha,
      {
        method: PIXEL_EXACT,
        pass: checked.pass,
        outcome,
        option: baseline.option,
        optionCommitSha: baseline.captureCommitSha,
        components: checked.entries,
      },
      outcome,
    );
    return {
      step,
      sight: step.step === "recorded" ? sight(project.repo, checked.seen) : null,
    };
  }

  return {
    locking,

    /** Design items in a lock state: the ones the reconcile pass looks at. */
    async pending(): Promise<string[]> {
      const states = [...new Set(moves.map((m) => m.from))];
      const nodes = (
        await Promise.all(states.map((state) => store.listNodes({ state })))
      ).flat();
      return nodes.filter(locking).map((n) => n.id);
    },

    /** Whether the lock would read CI's bundle at the item's head now. Writes nothing. */
    async due(nodeId: string): Promise<boolean> {
      const at = await first(store, nodeId);
      return at.wait === null;
    },

    /**
     * Checks the head's renders of the approved screens and records the result, or says why
     * not. Repeating it for the same head writes nothing more.
     */
    async lock(nodeId: string): Promise<ScreenLockStep> {
      return (await run(nodeId, false)).step;
    },

    /**
     * The same step and record as `lock`, and for a head it recorded or refused, what it saw
     * there for the comment on the pull request (ADR 0121). Never part of the record.
     */
    see(nodeId: string): Promise<SeenLockStep> {
      return run(nodeId, true);
    },
  };
}

export type ScreenLocks = ReturnType<typeof createScreenLocks>;

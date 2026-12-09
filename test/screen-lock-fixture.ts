// Test support for the screen lock (ADR 0120 slice 4, D-546): a design item whose option screens
// option capture recorded at HEAD from the `screens` bundle (./option-capture-fixture.ts), with
// Didi's approval of option `a` (screens `example-button/home` and `example-button/settings`),
// then put In QA review with CI's run at the build head BUILD, whose changed paths do not touch
// the screenshot pipeline. A helper puts CI's `screens` bundle at a commit: the approved screens
// in option a's folder or under `screens/`, each with its approved pixels unless a test changes
// them, beside a screen nobody locked. An item whose options are pages is set up the same way with
// no screens. Synthetic images and a made-up renderer only.
import { createHash } from "node:crypto";

import type { FakeScreenshotBundles } from "../src/adapters/screenshots/fake.ts";
import { encodePng, pngCodec } from "../src/adapters/screenshots/png.ts";
import { approvalDecision } from "../src/core/approvals.ts";
import { visualApprovalTopic } from "../src/core/guards/design.ts";
import { createLibrary } from "../src/core/library.ts";
import { createOptionCaptures } from "../src/core/option-capture.ts";
import type {
  Renderer,
  ScreenOption,
  ScreenShot,
} from "../src/core/screenshot-manifest.ts";
import type { GateRequest } from "../src/core/store.ts";
import { solidRaster, type Raster } from "../src/core/visual-diff.ts";
import {
  FEATURE,
  SCREEN_FEATURE,
  SCREENS_RENDERER,
  setupCapture,
  type CaptureSetup,
} from "./option-capture-fixture.ts";
import { HEAD, REPO, type ReconcileFixture } from "./reconcile-fixture.ts";

/** The build head the lock checks. */
export const BUILD = "e".repeat(40);
/** The approved option's folder. */
export const APPROVED_PATH = `${FEATURE}/options/a`;
/** The other option's folder, which Didi did not pick. */
export const OTHER_PATH = `${FEATURE}/options/b`;
/** Option a's screens, as the lock lists them: sorted, each at the `phone` render. */
export const LOCKED = [`${SCREEN_FEATURE}/home`, `${SCREEN_FEATURE}/settings`];
/** The build head's changed paths: the move of the approved option's code, no pipeline path. */
export const BUILD_PATHS = [
  `${APPROVED_PATH}/screens/home.screen.tsx`,
  "components/example-button/ExampleButton.tsx",
  `screens/${SCREEN_FEATURE}/home.screen.tsx`,
];

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** One render the head's `screens` bundle holds. */
export interface HeadScreen {
  screen: string;
  /** `phone` unless given. */
  render?: string;
  /** In option a's folder (the default), under `screens/`, or in another option's folder. */
  at?: "option" | "screens" | ScreenOption;
  /** The pixels: the approved render's unless given. */
  raster?: Raster;
  /** The PNG's bytes: `encodePng(raster)` unless given. */
  bytes?: Uint8Array;
  /** The manifest's SHA-256: the bytes' unless given. */
  sha256?: string;
  /** Leaves the PNG out of the bundle's files. */
  withoutFile?: boolean;
}

export interface LockSetup {
  capture: CaptureSetup;
  nodeId: string;
  screenshots: FakeScreenshotBundles;
  /** Didi's approved visual-approval request. */
  request: GateRequest;
  /** The approved pixels of one of option a's screens. */
  approved(screen: string): Raster;
  /** Option a's screens with their approved pixels, in its folder or under `screens/`. */
  approvedScreens(at?: "option" | "screens"): HeadScreen[];
  /**
   * Puts CI's `screens` bundle at a commit (BUILD unless given) with these renders and a screen
   * nobody locked under `screens/`. The manifest names `SCREENS_RENDERER` unless `renderer` is
   * given (null leaves it out).
   */
  putHead(
    screens: HeadScreen[],
    extra?: { sha?: string; renderer?: Renderer | null },
  ): void;
}

const fileName = (screen: string) => screen.slice(screen.indexOf("/") + 1);

export async function setupLock(
  f: ReconcileFixture,
  options: {
    screenshots?: FakeScreenshotBundles;
    /** Records CI's run at BUILD with `BUILD_PATHS` (true unless given). */
    buildCi?: boolean;
    /** Puts the item In QA review after Didi's pick (true unless given). */
    review?: boolean;
    /** Captures option screens (true unless given); false captures the option pages only. */
    screens?: boolean;
    /** The captured `screens` manifest names `SCREENS_RENDERER` (true unless given). */
    captureRenderer?: boolean;
  } = {},
): Promise<LockSetup> {
  await f.setting("dry_run", false);
  const capture = await setupCapture(f, {
    ...(options.screenshots ? { screenshots: options.screenshots } : {}),
  });
  const { nodeId, screenshots } = capture;
  if (options.screens !== false) {
    capture.putScreens(["a", "b"], { renderer: options.captureRenderer !== false });
  }
  const captured = await createOptionCaptures({
    ...f.deps,
    screenshots,
    png: pngCodec,
  }).capture(nodeId);
  if (captured.step !== "opened")
    throw new Error(`capture did not open: ${captured.step}`);
  const [request] = await f.store.listGateRequests(
    f.projectId,
    visualApprovalTopic(nodeId),
  );
  if (!request) throw new Error("no visual-approval request");
  f.advanceMinutes(1);
  await createLibrary(f.deps).answerGateRequest(
    request.id,
    approvalDecision(request, {
      choice: "approve",
      words: null,
      approvers: ["anonymous"],
      options: ["a"],
    }),
  );
  f.advanceMinutes(1);
  if (options.review !== false) {
    const node = await f.store.getNode(nodeId);
    if (!node) throw new Error("no item");
    await f.store.changeNodeState(nodeId, node.version, {
      state: "in_qa_review",
      substate: null,
      ownerRole: "qa",
      blockedReason: null,
      stateSince: f.clock.now(),
      updatedAt: f.clock.now(),
    });
  }
  if (options.buildCi !== false) await capture.ciAt(BUILD, [], BUILD_PATHS);
  f.advanceMinutes(1);

  const approved = (screen: string): Raster => {
    const raster = capture.screenRasters.get(
      `${APPROVED_PATH}/screens/${fileName(screen)}/phone.png`,
    );
    if (!raster) throw new Error(`no approved render of ${screen}`);
    return raster;
  };

  function putHead(
    screens: HeadScreen[],
    extra: { sha?: string; renderer?: Renderer | null } = {},
  ) {
    const sha = extra.sha ?? BUILD;
    const files = new Map<string, Uint8Array>();
    const entries: ScreenShot[] = [];
    const add = (shot: HeadScreen & { raster: Raster }) => {
      const render = shot.render ?? "phone";
      const at = shot.at ?? "option";
      const option: ScreenOption | null =
        at === "option"
          ? { name: "a", path: APPROVED_PATH }
          : at === "screens"
            ? null
            : at;
      const folder = option
        ? `${option.path}/screens`
        : `screens/${shot.screen.slice(0, shot.screen.indexOf("/"))}`;
      const file = `${folder}/${fileName(shot.screen)}/${render}.png`;
      const bytes = shot.bytes ?? encodePng(shot.raster);
      if (!shot.withoutFile) files.set(file, bytes);
      entries.push({
        screen: shot.screen,
        render,
        option,
        file,
        sha256: shot.sha256 ?? sha256(bytes),
        width: shot.raster.width,
        height: shot.raster.height,
      });
    };
    add({
      screen: "example/welcome",
      at: "screens",
      raster: solidRaster(375, 640, [240, 240, 240, 255]),
    });
    for (const shot of screens)
      add({ ...shot, raster: shot.raster ?? approved(shot.screen) });
    const renderer = extra.renderer === undefined ? SCREENS_RENDERER : extra.renderer;
    screenshots.put(REPO, sha, "screens", {
      manifest: {
        foremanScreenshots: 2,
        kind: "screens",
        commit: sha,
        ...(renderer === null ? {} : { renderer }),
        screens: entries,
      },
      files,
    });
  }

  return {
    capture,
    nodeId,
    screenshots,
    request,
    approved,
    approvedScreens: (at = "option") => LOCKED.map((screen) => ({ screen, at })),
    putHead,
  };
}

export { HEAD, REPO };

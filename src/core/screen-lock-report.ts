// The screen lock's result shown on the pull request (ADR 0121 slice 1, D-557). Plain code, no
// model. Once per head the lock checks, the runner posts one comment in the pull request's
// conversation:
//
// - When. A recorded result (`match` or `differs`) posts right after the lock writes it, from
//   whichever caller recorded it: the ingest flow or the reconcile backstop. A refusal records
//   nothing and the backstop asks again on later passes, so only the ingest flow's call posts
//   one. Waits and no-ops post nothing, and nothing posts while the kill switch or dry run is on,
//   read again just before the post.
// - What. A first line with the result and the head's short hash, one sentence on what the lock
//   is, then each screen and render that differs: its name, the lock's fixed finding and a
//   two-column table, approved and this commit, each image at most 360 pixels wide. For other
//   pixels both images show the changed area outlined (a 2-pixel box in one colour, drawn here on
//   the decoded pixels, just outside the area); another size shows both with no outline; not
//   rendered shows the approved image only. When GitHub no longer keeps the approved image, or it
//   cannot be read, a fixed sentence says so. The matching screens are listed by name in a
//   collapsed list. A refusal shows the lock's fixed refusal text and no images. A hidden marker
//   starts the comment.
// - Safe text. The words are fixed text plus screen ids and render names from CI's checked
//   manifest (as option capture recorded them), short hashes and numbers. Each name has its
//   control characters and line breaks made spaces, `<` escaped, `@` kept from mentioning, and
//   sits in a code span with no backtick of its own, so it can never become a link. The only
//   links are the image addresses built here from the repository's name, the image commit's
//   hash and the file names made here. The comment is cut to a fixed length.
// - Images. Only images the lock checked against CI's manifest (`screenRaster`) are used, encoded
//   again with the PNG writer. They are committed to `refs/foreman/screen-lock/<pull request>`
//   through the image port (src/adapters/github/screen-lock-images.ts), and the comment links
//   each by its raw address at that commit. When they cannot be written, the comment still posts,
//   with no images and a fixed sentence saying so.
//
// The comment goes through the QA App's comment post (`QaReportPoster.postComment`, D-522); its
// title says it is Foreman's screen lock, not QA's review. Every refusal of the image write or the
// post is a fixed reason in the flow's result, never an error, never retried, never read by a
// guard and never a block on a move. Plain logic over an injected store, image port, poster and
// PNG writer (D-162); the builders below are pure.
import { GITHUB_ORGANIZATION, organizationRepositoryName } from "./bootstrap-access.ts";
import { latest, readCiRun } from "./guards/evidence.ts";
import { heldBy } from "./option-capture.ts";
import {
  MAX_POST_CHARS,
  safeText,
  type QaPostResult,
  type QaReportPoster,
} from "./qa-report.ts";
import {
  LOCK_FINDING_TEXT,
  LOCK_REFUSAL_TEXT,
  type LockDifference,
  type LockRefusal,
  type SeenLockStep,
  type SeenScreen,
  type ScreenLockStep,
} from "./screen-lock.ts";
import type { Store } from "./store.ts";
import type { PngCodec, Raster, Region } from "./visual-diff.ts";

/** The comment's first line, hidden, so a reader of the thread can find the lock's comments. */
export const LOCK_COMMENT_MARKER = "<!-- foreman-screen-lock -->";
/** The widest an image is shown in the comment, in pixels. */
export const MAX_IMAGE_WIDTH = 360;
/** The outline's thickness, in pixels. */
export const OUTLINE_WIDTH = 2;
/** The outline's one colour: magenta, fully opaque. */
export const OUTLINE_RGBA: readonly [number, number, number, number] = [
  255, 0, 255, 255,
];

/** The fixed sentence on what the lock is. */
export const LOCK_INTRO =
  "The screen lock compares each screen Didi approved, pixel for pixel, with CI's drawing at this commit. It is plain code, with no model.";
/** The fixed sentence when the approved image is wanted and not shown. */
export const APPROVED_IMAGE_GONE =
  "The approved image is not shown: GitHub no longer keeps it, or it could not be read.";
/** The fixed sentence when the images could not be written. */
export const IMAGES_NOT_STORED =
  "The images could not be stored on GitHub this time, so this comment shows none.";
const FOOTER =
  "_Posted by Foreman's screen lock, not by QA's review. A new commit gets a new comment once the lock checks it._";
const CUT_NOTE = "(Cut here: the full result is in Foreman's records.)";

/** One file the image port writes. */
export interface LockImageFile {
  /** A file name made here: lowercase letters, digits and hyphens, then `.png`. */
  path: string;
  bytes: Uint8Array;
}

export type LockImagesResult =
  { written: true; commitSha: string } | { written: false; reason: string };

/** GitHub's side: the images' commit on the pull request's own reference. */
export interface ScreenLockImages {
  /**
   * Commits `files`, and only them, on `refs/foreman/screen-lock/<pullRequest>` in `repo`, on the
   * reference's current tip (none on the first post). Never throws: a refusal is a fixed reason.
   */
  write(
    repo: string,
    pullRequest: number,
    files: readonly LockImageFile[],
    message: string,
  ): Promise<LockImagesResult>;
}

/** Who asked the lock: the ingest flow after CI's end, or the reconcile backstop. */
export type LockCaller = "ingest" | "backstop";

/** What the post did, in the flow's result. Fixed words and numbers only. */
export type LockReport =
  | { step: "skipped"; reason: "kill_switch" | "dry_run" | "no_pull_request" }
  | {
      step: "posted";
      pullRequest: number;
      /** The images' write, when the comment had images to show. */
      images?: LockImagesResult;
      comment: QaPostResult;
    }
  /** Something threw on the way; nothing is kept from the error. */
  | { step: "failed" };

/** One image the comment shows: its file in the images' commit and its shown width. */
export interface ShownImage {
  file: string;
  width: number;
}

/** One locked screen and render as the comment shows it. */
export interface ShownScreen {
  screen: string;
  render: string;
  difference: LockDifference | null;
  changedArea: Region | null;
  approved: ShownImage | null;
  head: ShownImage | null;
  /** The approved image is wanted and not shown: GitHub no longer keeps it, or it is unreadable. */
  approvedGone: boolean;
}

/** One image to write: its file name and its pixels, outlined when it shows a changed area. */
export interface LockImage {
  file: string;
  raster: Raster;
}

export type LockCommentInput =
  | {
      headSha: string;
      screens: readonly ShownScreen[];
      /** The raw address the images' files sit under, or null when none were written. */
      imageBase: string | null;
    }
  | { headSha: string; refusal: LockRefusal };

/**
 * A copy of the raster with a box of `OUTLINE_WIDTH` pixels in `OUTLINE_RGBA` drawn just outside
 * `area`, so the changed pixels stay visible, clipped at the image's edges.
 */
export function outlineArea(raster: Raster, area: Region): Raster {
  const { width, height } = raster;
  const data = new Uint8Array(raster.data);
  const left = area.x - OUTLINE_WIDTH;
  const top = area.y - OUTLINE_WIDTH;
  const right = area.x + area.width + OUTLINE_WIDTH;
  const bottom = area.y + area.height + OUTLINE_WIDTH;
  for (let y = Math.max(0, top); y < Math.min(height, bottom); y++) {
    for (let x = Math.max(0, left); x < Math.min(width, right); x++) {
      const inside =
        x >= area.x &&
        x < area.x + area.width &&
        y >= area.y &&
        y < area.y + area.height;
      if (!inside) data.set(OUTLINE_RGBA, (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

/** Lowercase letters, digits and single hyphens only, at most `max` characters, never empty. */
function slug(text: string, max: number): string {
  const made = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, max)
    .replace(/-+$/, "");
  return made === "" ? "x" : made;
}

/**
 * The file of one image: the head's short hash, the render's place in the list (so two names
 * never meet), the screen id, the render's name and the side. Deterministic and safe.
 */
export function lockImageFile(
  headSha: string,
  index: number,
  screen: string,
  render: string,
  side: "approved" | "head",
): string {
  return `${slug(headSha, 7)}-${index + 1}-${slug(screen, 80)}-${slug(render, 32)}-${side}.png`;
}

/**
 * The images a recorded result's comment shows, and each screen as it shows them: for other
 * pixels both images, outlined when the lock measured the area; for another size both; for a
 * render not drawn the approved one only. Nothing for a screen that matches.
 */
export function lockImagesOf(
  headSha: string,
  screens: readonly SeenScreen[],
): { images: LockImage[]; screens: ShownScreen[] } {
  const images: LockImage[] = [];
  const shown = screens.map((s, index): ShownScreen => {
    const { screen, render, difference, changedArea } = s;
    if (difference === null) {
      return {
        screen,
        render,
        difference,
        changedArea,
        approved: null,
        head: null,
        approvedGone: false,
      };
    }
    const outline =
      difference === "pixels_differ" &&
      changedArea !== null &&
      s.approved !== null &&
      s.head !== null &&
      s.approved.width === s.head.width &&
      s.approved.height === s.head.height
        ? changedArea
        : null;
    const add = (raster: Raster, side: "approved" | "head"): ShownImage => {
      const file = lockImageFile(headSha, index, screen, render, side);
      images.push({ file, raster: outline ? outlineArea(raster, outline) : raster });
      return { file, width: Math.min(MAX_IMAGE_WIDTH, raster.width) };
    };
    const approved = s.approved ? add(s.approved, "approved") : null;
    const head = difference !== "not_rendered" && s.head ? add(s.head, "head") : null;
    return {
      screen,
      render,
      difference,
      changedArea,
      approved,
      head,
      approvedGone: s.approved === null,
    };
  });
  return { images, screens: shown };
}

/**
 * The raw address the images' files sit under at their commit, or null when the repository is
 * not `didi-build/<name>` or the hash is not a full commit hash.
 */
export function rawImageBase(repo: string, commitSha: string): string | null {
  const name = organizationRepositoryName(repo);
  if (name === null || !/^[0-9a-f]{40}$/.test(commitSha)) return null;
  return `https://raw.githubusercontent.com/${GITHUB_ORGANIZATION}/${name}/${commitSha}/`;
}

/** A head's short hash, made safe to show. */
const short = (sha: string): string => safeText(sha.slice(0, 7), 7);

/** A name from the manifest in a code span it cannot leave: one line, no backtick. */
const named = (text: string): string =>
  `\`${safeText(text.replace(/`/g, "'"), 130).replace(/\s+/g, " ")}\``;

const screenName = (s: { screen: string; render: string }): string =>
  `${named(s.screen)}, ${named(s.render)}`;

const plural = (n: number, one: string, many: string): string =>
  n === 1 ? `1 ${one}` : `${n} ${many}`;

function headline(input: LockCommentInput): string {
  const at = `Foreman's screen lock on ${short(input.headSha)}`;
  if ("refusal" in input) return `**${at}: the lock could not check this commit**`;
  const changed = input.screens.filter((s) => s.difference !== null).length;
  if (changed === 0) return `**${at}: every approved screen matches**`;
  const total = plural(input.screens.length, "approved screen", "approved screens");
  return `**${at}: ${changed} of ${total} changed**`;
}

type DifferingScreen = ShownScreen & { difference: LockDifference };

const differs = (s: ShownScreen): s is DifferingScreen => s.difference !== null;

/** The lines of one screen and render that differs. */
function differingScreen(s: DifferingScreen, imageBase: string | null): string[] {
  const out = [`#### ${screenName(s)}`, "", LOCK_FINDING_TEXT[s.difference]];
  const showsImages = imageBase !== null && (s.approved !== null || s.head !== null);
  const area = s.changedArea;
  if (area) {
    const outlined =
      showsImages && s.approved !== null && s.head !== null
        ? ", outlined in magenta in both images."
        : ".";
    out.push(
      "",
      `The pixels that differ lie inside x ${area.x} to ${area.x + area.width - 1} and y ${area.y} to ${area.y + area.height - 1} of the approved image${outlined}`,
    );
  }
  if (s.approvedGone) out.push("", APPROVED_IMAGE_GONE);
  if (showsImages) {
    const cell = (image: ShownImage | null, alt: string, none: string) =>
      image
        ? `<img src="${imageBase}${image.file}" width="${image.width}" alt="${alt}">`
        : `_${none}_`;
    out.push(
      "",
      "| Approved | This commit |",
      "| :-: | :-: |",
      `| ${cell(s.approved, "Approved", "Not available")} | ${cell(
        s.head,
        "This commit",
        "Not rendered",
      )} |`,
    );
  }
  return out;
}

/** A whole comment, cut at a line break to the post's bound with a line saying so. */
function bounded(text: string): string {
  if (text.length <= MAX_POST_CHARS) return text;
  const closing = "\n\n</details>";
  const room = MAX_POST_CHARS - CUT_NOTE.length - closing.length - 2;
  const at = text.lastIndexOf("\n", room);
  const kept = text.slice(0, at > 0 ? at : room);
  const open = kept.includes("<details>") && !kept.includes("</details>");
  return `${kept}${open ? closing : ""}\n\n${CUT_NOTE}`;
}

/** The comment for a head the lock checked (ADR 0121 section 2). */
export function lockCommentOf(input: LockCommentInput): string {
  const out = [LOCK_COMMENT_MARKER, headline(input), "", LOCK_INTRO];
  if ("refusal" in input) {
    out.push("", `Why: ${LOCK_REFUSAL_TEXT[input.refusal]}.`);
  } else {
    const differing = input.screens.filter(differs);
    const matching = input.screens.filter((s) => !differs(s));
    const hasImages = differing.some((s) => s.approved !== null || s.head !== null);
    if (hasImages && input.imageBase === null) out.push("", IMAGES_NOT_STORED);
    for (const s of differing) out.push("", ...differingScreen(s, input.imageBase));
    if (matching.length > 0) {
      out.push(
        "",
        "<details>",
        `<summary>${plural(matching.length, "approved screen matches", "approved screens match")}</summary>`,
        "",
        ...matching.map((s) => `- ${screenName(s)}`),
        "",
        "</details>",
      );
    }
  }
  out.push("", FOOTER);
  return bounded(out.join("\n"));
}

/** The images' commit message: fixed words and the head's short hash. */
export const lockImagesMessage = (headSha: string): string =>
  `Foreman screen lock images for ${slug(headSha, 7)}`;

export interface ScreenLockReportDeps {
  store: Store;
  screenLockImages: ScreenLockImages;
  /** The QA App's comment post, `pull_requests: write` for one repository (D-522). */
  qaReports: Pick<QaReportPoster, "postComment">;
  png: Pick<PngCodec, "encode">;
}

export function createScreenLockReports(deps: ScreenLockReportDeps) {
  const { store, screenLockImages, qaReports, png } = deps;

  async function post(
    step: Extract<ScreenLockStep, { step: "recorded" | "refused" }>,
    sight: NonNullable<SeenLockStep["sight"]>,
  ): Promise<LockReport> {
    const held = await heldBy(store);
    if (held) return { step: "skipped", reason: held };
    const ci = latest(
      await store.listEvidence({
        nodeId: step.nodeId,
        kind: "ci_run",
        commitSha: sight.headSha,
      }),
    );
    const pullRequest = ci ? readCiRun(ci.payload)?.pr : undefined;
    if (pullRequest === undefined)
      return { step: "skipped", reason: "no_pull_request" };
    const { headSha, repo } = sight;
    if (step.step === "refused") {
      const body = lockCommentOf({ headSha, refusal: step.reason });
      const comment = await qaReports.postComment(repo, pullRequest, body);
      return { step: "posted", pullRequest, comment };
    }
    const plan = lockImagesOf(headSha, sight.screens);
    let images: LockImagesResult | undefined;
    let imageBase: string | null = null;
    if (plan.images.length > 0) {
      const files = plan.images.map((i) => ({
        path: i.file,
        bytes: png.encode(i.raster),
      }));
      images = await screenLockImages.write(
        repo,
        pullRequest,
        files,
        lockImagesMessage(headSha),
      );
      imageBase = images.written ? rawImageBase(repo, images.commitSha) : null;
    }
    const body = lockCommentOf({ headSha, screens: plan.screens, imageBase });
    const comment = await qaReports.postComment(repo, pullRequest, body);
    return { step: "posted", pullRequest, ...(images ? { images } : {}), comment };
  }

  return {
    /**
     * Posts the lock's result for a head it checked, or returns null when nothing is due: a
     * recorded result from either caller, a refusal only from the ingest flow's call. Never
     * throws.
     */
    async show(seen: SeenLockStep, caller: LockCaller): Promise<LockReport | null> {
      const { step, sight } = seen;
      if (sight === null) return null;
      if (step.step !== "recorded" && step.step !== "refused") return null;
      if (step.step === "refused" && caller !== "ingest") return null;
      try {
        return await post(step, sight);
      } catch {
        return { step: "failed" };
      }
    },
  };
}

export type ScreenLockReports = ReturnType<typeof createScreenLockReports>;

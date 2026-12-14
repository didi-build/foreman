// Unit seam: the screen lock's comment on the pull request (ADR 0121 slice 1, D-557). The pure
// builders on synthetic data: the comment (every screen matching, one with other pixels and its
// area, one not rendered, one at another size, the approved image gone, a refusal, the images
// not stored, escaping and the length cap), the outline pixel by pixel, and the image files. Then
// the post (`createScreenLockReports`) on the memory store with the real contracts, starting from
// a real option screens capture and Didi's approval (./screen-lock-fixture.ts), with recording
// stand-ins for the image write and the QA App's comment post: what it writes and posts for a
// recorded result and a refusal, which caller may post what, the switches read again, and every
// refusal a fixed reason. Synthetic data only; no GitHub and no network.
import { describe, expect, it } from "vitest";

import { FakeQaReports } from "../src/adapters/github/qa-reports-fake.ts";
import { FakeScreenLockImages } from "../src/adapters/github/screen-lock-images-fake.ts";
import { decodePng, pngCodec } from "../src/adapters/screenshots/png.ts";
import { MAX_POST_CHARS } from "../src/core/qa-report.ts";
import {
  APPROVED_IMAGE_GONE,
  createScreenLockReports,
  IMAGES_NOT_STORED,
  LOCK_COMMENT_MARKER,
  LOCK_INTRO,
  lockCommentOf,
  lockImageFile,
  lockImagesOf,
  MAX_IMAGE_WIDTH,
  OUTLINE_RGBA,
  outlineArea,
  rawImageBase,
  type ShownScreen,
} from "../src/core/screen-lock-report.ts";
import {
  createScreenLocks,
  LOCK_FINDING_TEXT,
  LOCK_REFUSAL_TEXT,
  type SeenScreen,
} from "../src/core/screen-lock.ts";
import { paintBox, solidRaster, type Raster } from "../src/core/visual-diff.ts";
import { createReconcileFixture } from "./reconcile-fixture.ts";
import { BUILD, LOCKED, REPO, setupLock } from "./screen-lock-fixture.ts";

const HEAD_SHA = "abcdef1234567890abcdef1234567890abcdef12";
const IMAGE_COMMIT = "c".repeat(40);
const BASE = `https://raw.githubusercontent.com/didi-build/form-trial/${IMAGE_COMMIT}/`;
const [HOME, SETTINGS] = LOCKED as [string, string];
const GREY: readonly [number, number, number, number] = [250, 250, 250, 255];

/** The RGBA bytes of one pixel. */
const pixel = (r: Raster, x: number, y: number) =>
  Array.from(r.data.subarray((y * r.width + x) * 4, (y * r.width + x) * 4 + 4));

const matching = (screen: string): ShownScreen => ({
  screen,
  render: "phone",
  difference: null,
  changedArea: null,
  approved: null,
  head: null,
  approvedGone: false,
});

const image = (index: number, screen: string, side: "approved" | "head") => ({
  file: lockImageFile(HEAD_SHA, index, screen, "phone", side),
  width: 360,
});

describe("the screen lock's comment (unit: pure builders, ADR 0121 slice 1)", () => {
  it("says every approved screen matches, names them in a collapsed list, and shows no image", () => {
    const body = lockCommentOf({
      headSha: HEAD_SHA,
      screens: [matching("checkout/home"), matching("checkout/summary")],
      imageBase: null,
    });
    expect(body).toBe(
      [
        LOCK_COMMENT_MARKER,
        "**Foreman's screen lock on abcdef1: every approved screen matches**",
        "",
        LOCK_INTRO,
        "",
        "<details>",
        "<summary>2 approved screens match</summary>",
        "",
        "- `checkout/home`, `phone`",
        "- `checkout/summary`, `phone`",
        "",
        "</details>",
        "",
        "_Posted by Foreman's screen lock, not by QA's review. A new commit gets a new comment once the lock checks it._",
      ].join("\n"),
    );
    expect(body).not.toContain("<img");
    expect(body).not.toContain(IMAGES_NOT_STORED);
  });

  it("shows a screen with other pixels as two images side by side, the area outlined in both", () => {
    const body = lockCommentOf({
      headSha: HEAD_SHA,
      screens: [
        matching("checkout/home"),
        {
          screen: "checkout/summary",
          render: "phone",
          difference: "pixels_differ",
          changedArea: { x: 10, y: 20, width: 5, height: 3 },
          approved: image(1, "checkout/summary", "approved"),
          head: image(1, "checkout/summary", "head"),
          approvedGone: false,
        },
      ],
      imageBase: BASE,
    });
    expect(body).toBe(
      [
        LOCK_COMMENT_MARKER,
        "**Foreman's screen lock on abcdef1: 1 of 2 approved screens changed**",
        "",
        LOCK_INTRO,
        "",
        "#### `checkout/summary`, `phone`",
        "",
        LOCK_FINDING_TEXT.pixels_differ,
        "",
        "The pixels that differ lie inside x 10 to 14 and y 20 to 22 of the approved image, outlined in magenta in both images.",
        "",
        "| Approved | This commit |",
        "| :-: | :-: |",
        `| <img src="${BASE}abcdef1-2-checkout-summary-phone-approved.png" width="360" alt="Approved"> | <img src="${BASE}abcdef1-2-checkout-summary-phone-head.png" width="360" alt="This commit"> |`,
        "",
        "<details>",
        "<summary>1 approved screen matches</summary>",
        "",
        "- `checkout/home`, `phone`",
        "",
        "</details>",
        "",
        "_Posted by Foreman's screen lock, not by QA's review. A new commit gets a new comment once the lock checks it._",
      ].join("\n"),
    );
  });

  it("shows a render not drawn with the approved image only, and another size with both images and no outline", () => {
    const body = lockCommentOf({
      headSha: HEAD_SHA,
      screens: [
        {
          screen: "checkout/home",
          render: "phone",
          difference: "not_rendered",
          changedArea: null,
          approved: image(0, "checkout/home", "approved"),
          head: null,
          approvedGone: false,
        },
        {
          screen: "checkout/summary",
          render: "phone",
          difference: "size_differs",
          changedArea: null,
          approved: image(1, "checkout/summary", "approved"),
          head: image(1, "checkout/summary", "head"),
          approvedGone: false,
        },
      ],
      imageBase: BASE,
    });
    expect(body).toContain(
      "**Foreman's screen lock on abcdef1: 2 of 2 approved screens changed**",
    );
    expect(body).toContain(LOCK_FINDING_TEXT.not_rendered);
    expect(body).toContain(
      `| <img src="${BASE}abcdef1-1-checkout-home-phone-approved.png" width="360" alt="Approved"> | _Not rendered_ |`,
    );
    expect(body).toContain(LOCK_FINDING_TEXT.size_differs);
    expect(body).toContain(
      `| <img src="${BASE}abcdef1-2-checkout-summary-phone-approved.png" width="360" alt="Approved"> | <img src="${BASE}abcdef1-2-checkout-summary-phone-head.png" width="360" alt="This commit"> |`,
    );
    expect(body).not.toContain("outlined");
    expect(body).not.toContain("<details>");
  });

  it("shows only this commit's image, with a fixed sentence, when GitHub no longer keeps the approved one", () => {
    const body = lockCommentOf({
      headSha: HEAD_SHA,
      screens: [
        {
          screen: "checkout/home",
          render: "phone",
          difference: "pixels_differ",
          changedArea: null,
          approved: null,
          head: image(0, "checkout/home", "head"),
          approvedGone: true,
        },
        {
          screen: "checkout/summary",
          render: "phone",
          difference: "not_rendered",
          changedArea: null,
          approved: null,
          head: null,
          approvedGone: true,
        },
      ],
      imageBase: BASE,
    });
    expect(body.split(APPROVED_IMAGE_GONE)).toHaveLength(3);
    expect(body).toContain(
      `| _Not available_ | <img src="${BASE}abcdef1-1-checkout-home-phone-head.png" width="360" alt="This commit"> |`,
    );
    // A render not drawn whose approved image is gone has nothing to show: no table.
    expect(body.match(/\| Approved \| This commit \|/g)).toHaveLength(1);
    expect(body).not.toContain("differ lie inside");
  });

  it("shows no image and says why when the images could not be stored", () => {
    const body = lockCommentOf({
      headSha: HEAD_SHA,
      screens: [
        {
          screen: "checkout/home",
          render: "phone",
          difference: "pixels_differ",
          changedArea: { x: 0, y: 0, width: 1, height: 1 },
          approved: image(0, "checkout/home", "approved"),
          head: image(0, "checkout/home", "head"),
          approvedGone: false,
        },
      ],
      imageBase: null,
    });
    expect(body).toContain(IMAGES_NOT_STORED);
    expect(body).toContain(
      "The pixels that differ lie inside x 0 to 0 and y 0 to 0 of the approved image.",
    );
    expect(body).not.toContain("<img");
    expect(body).not.toContain("http");
  });

  it("shows a refusal in the lock's fixed words, with no image", () => {
    const body = lockCommentOf({ headSha: HEAD_SHA, refusal: "renderer_changed" });
    expect(body).toBe(
      [
        LOCK_COMMENT_MARKER,
        "**Foreman's screen lock on abcdef1: the lock could not check this commit**",
        "",
        LOCK_INTRO,
        "",
        `Why: ${LOCK_REFUSAL_TEXT.renderer_changed}.`,
        "",
        "_Posted by Foreman's screen lock, not by QA's review. A new commit gets a new comment once the lock checks it._",
      ].join("\n"),
    );
    for (const reason of Object.keys(
      LOCK_REFUSAL_TEXT,
    ) as (keyof typeof LOCK_REFUSAL_TEXT)[]) {
      const text = lockCommentOf({ headSha: HEAD_SHA, refusal: reason });
      expect(text).toContain(LOCK_REFUSAL_TEXT[reason]);
      expect(text).not.toContain("<img");
    }
  });

  it("escapes <, keeps @ from mentioning, turns control characters and line breaks into spaces, and keeps each name in its code span", () => {
    const body = lockCommentOf({
      headSha: "<b>@didi\u0007",
      screens: [
        {
          ...matching("x/<img src=x onerror=alert(1)>"),
          render: "@didi\u0000`[link](https://example.com)`\n\n# heading",
        },
        {
          screen: "a/b\u001b[31m",
          render: "phone",
          difference: "pixels_differ",
          changedArea: null,
          approved: null,
          head: null,
          approvedGone: false,
        },
      ],
      imageBase: null,
    });
    expect(body).not.toMatch(
      /<(?!!-- foreman-screen-lock -->|details>|\/details>|summary>|\/summary>)/,
    );
    expect(body).toContain("`x/&lt;img src=x onerror=alert(1)>`");
    expect(body).not.toMatch(/@(?!\u200b)/);
    const controls = [...body].filter((c) => {
      const code = c.charCodeAt(0);
      return (code < 0x20 && c !== "\n") || (code >= 0x7f && code <= 0x9f);
    });
    expect(controls).toEqual([]);
    expect(body).toContain("`@\u200bdidi '[link](https://example.com)' # heading`");
    expect(body).not.toContain("\n# heading");
    expect(body).toContain("**Foreman's screen lock on &lt;b>@\u200bdid: ");
  });

  it("cuts a comment longer than GitHub's bound at a line break, closes the list and says so", () => {
    const screens: ShownScreen[] = [];
    for (let i = 0; i < 400; i++) {
      const screen = `feature-${i}/${"s".repeat(60)}`;
      screens.push(
        i % 2 === 0
          ? {
              screen,
              render: "phone",
              difference: "pixels_differ",
              changedArea: { x: 1, y: 2, width: 3, height: 4 },
              approved: image(i, screen, "approved"),
              head: image(i, screen, "head"),
              approvedGone: false,
            }
          : matching(screen),
      );
    }
    const body = lockCommentOf({ headSha: HEAD_SHA, screens, imageBase: BASE });
    expect(body.length).toBeLessThanOrEqual(MAX_POST_CHARS);
    expect(body.startsWith(`${LOCK_COMMENT_MARKER}\n`)).toBe(true);
    expect(
      body.endsWith("\n\n(Cut here: the full result is in Foreman's records.)"),
    ).toBe(true);
    // Cut between lines, never inside an image's tag.
    const kept = body.slice(0, body.lastIndexOf("\n\n(Cut here"));
    for (const line of kept.split("\n")) {
      if (line.includes("<img")) expect(line.endsWith("|")).toBe(true);
    }
  });

  it("builds image addresses only from a didi-build repository and a full commit hash", () => {
    expect(rawImageBase("didi-build/form-trial", IMAGE_COMMIT)).toBe(BASE);
    expect(rawImageBase("octo-org/form-trial", IMAGE_COMMIT)).toBeNull();
    expect(rawImageBase("didi-build/form-trial", "abc")).toBeNull();
    expect(rawImageBase("didi-build/form-trial", "C".repeat(40))).toBeNull();
  });
});

describe("the outline and the image files (unit: pure builders, ADR 0121 slice 1)", () => {
  it("draws a 2-pixel box in one colour just outside the area, and leaves every other pixel", () => {
    const raster = solidRaster(12, 10, GREY);
    const drawn = outlineArea(raster, { x: 4, y: 3, width: 3, height: 2 });
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 12; x++) {
        const ring = x >= 2 && x <= 8 && y >= 1 && y <= 6;
        const inside = x >= 4 && x <= 6 && y >= 3 && y <= 4;
        expect(pixel(drawn, x, y), `${x},${y}`).toEqual(
          ring && !inside ? [...OUTLINE_RGBA] : [...GREY],
        );
      }
    }
    // The input is not changed.
    expect(raster.data.every((b, i) => b === GREY[i % 4])).toBe(true);
  });

  it("clips the box at the image's edges", () => {
    const drawn = outlineArea(solidRaster(6, 5, GREY), {
      x: 0,
      y: 0,
      width: 2,
      height: 5,
    });
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 6; x++) {
        expect(pixel(drawn, x, y), `${x},${y}`).toEqual(
          x === 2 || x === 3 ? [...OUTLINE_RGBA] : [...GREY],
        );
      }
    }
    const whole = outlineArea(solidRaster(4, 4, GREY), {
      x: 0,
      y: 0,
      width: 4,
      height: 4,
    });
    expect(whole.data.every((b, i) => b === GREY[i % 4])).toBe(true);
  });

  it("names each file from the short hash, its place, the screen, the render and the side, in lowercase letters, digits and hyphens", () => {
    expect(lockImageFile(HEAD_SHA, 0, "checkout/home", "phone", "approved")).toBe(
      "abcdef1-1-checkout-home-phone-approved.png",
    );
    expect(lockImageFile("ABC../\u0000", 11, "../A b/<c>", "", "head")).toBe(
      "abc-12-a-b-c-x-head.png",
    );
    // Two screens whose names make the same slug still get two files.
    expect(lockImageFile(HEAD_SHA, 0, "a-b/c", "phone", "head")).not.toBe(
      lockImageFile(HEAD_SHA, 1, "a/b-c", "phone", "head"),
    );
  });

  it("makes the images each difference shows: both for other pixels, outlined; both for another size; the approved one for a render not drawn; none for a match", () => {
    const approved = solidRaster(400, 20, GREY);
    const changed = paintBox(
      approved,
      { x: 5, y: 5, width: 2, height: 2 },
      [0, 0, 0, 255],
    );
    const screens: SeenScreen[] = [
      {
        screen: "f/match",
        render: "phone",
        difference: null,
        changedArea: null,
        head: null,
        approved: null,
      },
      {
        screen: "f/pixels",
        render: "phone",
        difference: "pixels_differ",
        changedArea: { x: 5, y: 5, width: 2, height: 2 },
        head: changed,
        approved,
      },
      {
        screen: "f/size",
        render: "phone",
        difference: "size_differs",
        changedArea: null,
        head: solidRaster(300, 30, GREY),
        approved,
      },
      {
        screen: "f/missing",
        render: "phone",
        difference: "not_rendered",
        changedArea: null,
        head: null,
        approved,
      },
      {
        screen: "f/gone",
        render: "phone",
        difference: "pixels_differ",
        changedArea: null,
        head: changed,
        approved: null,
      },
    ];
    const plan = lockImagesOf(HEAD_SHA, screens);
    expect(plan.images.map((i) => i.file)).toEqual([
      "abcdef1-2-f-pixels-phone-approved.png",
      "abcdef1-2-f-pixels-phone-head.png",
      "abcdef1-3-f-size-phone-approved.png",
      "abcdef1-3-f-size-phone-head.png",
      "abcdef1-4-f-missing-phone-approved.png",
      "abcdef1-5-f-gone-phone-head.png",
    ]);
    // Other pixels: both outlined at the same place; the area itself keeps its pixels.
    const [a, h] = [plan.images[0]!, plan.images[1]!];
    expect(pixel(a.raster, 3, 3)).toEqual([...OUTLINE_RGBA]);
    expect(pixel(h.raster, 3, 3)).toEqual([...OUTLINE_RGBA]);
    expect(pixel(a.raster, 5, 5)).toEqual([...GREY]);
    expect(pixel(h.raster, 5, 5)).toEqual([0, 0, 0, 255]);
    // Another size, a render not drawn and a gone approved image: no outline.
    for (const i of plan.images.slice(2)) {
      expect(
        i.raster.data.some((_, k) => k % 4 === 0 && i.raster.data[k + 1] === 0),
      ).toBe(i.file.endsWith("gone-phone-head.png"));
    }
    expect(
      plan.screens.map((s) => [
        s.screen,
        s.approved?.width ?? null,
        s.head?.width ?? null,
        s.approvedGone,
      ]),
    ).toEqual([
      ["f/match", null, null, false],
      ["f/pixels", MAX_IMAGE_WIDTH, MAX_IMAGE_WIDTH, false],
      ["f/size", MAX_IMAGE_WIDTH, 300, false],
      ["f/missing", MAX_IMAGE_WIDTH, null, false],
      ["f/gone", null, MAX_IMAGE_WIDTH, true],
    ]);
  });
});

/** A design item In QA review with Didi's approval of option a, and the post's stand-ins. */
async function setup() {
  const f = await createReconcileFixture();
  const t = await setupLock(f);
  const locks = createScreenLocks({
    ...f.deps,
    screenshots: t.screenshots,
    png: pngCodec,
  });
  const images = new FakeScreenLockImages();
  const comments = new FakeQaReports();
  const reports = createScreenLockReports({
    store: f.store,
    screenLockImages: images,
    qaReports: comments,
    png: pngCodec,
  });
  return { f, t, locks, images, comments, reports };
}

describe("the screen lock's post (unit: memory store, recording stand-ins, ADR 0121 slice 1)", () => {
  it("writes the images of a recorded result that differs, then posts one comment that links them at their commit", async () => {
    const { t, locks, images, comments, reports } = await setup();
    const changed = paintBox(
      t.approved(HOME),
      { x: 30, y: 40, width: 4, height: 2 },
      [0, 0, 0, 255],
    );
    t.putHead([{ screen: HOME, raster: changed }, { screen: SETTINGS }]);
    const seen = await locks.see(t.nodeId);
    expect(seen.step).toMatchObject({ step: "recorded", outcome: "differs" });
    expect(await reports.show(seen, "backstop")).toEqual({
      step: "posted",
      pullRequest: 7,
      images: { written: true, commitSha: images.writes[0]?.commitSha },
      comment: { posted: true },
    });
    expect(images.writes).toHaveLength(1);
    const [write] = images.writes as [(typeof images.writes)[number]];
    const short = BUILD.slice(0, 7);
    expect([write.repo, write.pullRequest, write.message]).toEqual([
      REPO,
      7,
      `Foreman screen lock images for ${short}`,
    ]);
    expect(write.files.map((file) => file.path)).toEqual([
      `${short}-1-example-button-home-phone-approved.png`,
      `${short}-1-example-button-home-phone-head.png`,
    ]);
    // The files are the checked images, outlined just outside the changed area.
    const approved = decodePng(write.files[0]!.bytes);
    const head = decodePng(write.files[1]!.bytes);
    expect(approved).toMatchObject({ width: 375, height: changed.height });
    expect(pixel(approved, 28, 38)).toEqual([...OUTLINE_RGBA]);
    expect(pixel(head, 35, 43)).toEqual([...OUTLINE_RGBA]);
    expect(pixel(approved, 30, 40)).toEqual(pixel(t.approved(HOME), 30, 40));
    expect(pixel(head, 30, 40)).toEqual([0, 0, 0, 255]);
    expect(pixel(head, 20, 200)).toEqual(pixel(changed, 20, 200));
    expect(comments.comments).toHaveLength(1);
    const [comment] = comments.comments as [(typeof comments.comments)[number]];
    expect([comment.repo, comment.pullRequest]).toEqual([REPO, 7]);
    const base = `https://raw.githubusercontent.com/${REPO}/${write.commitSha}/`;
    expect(comment.body).toContain(
      `<img src="${base}${write.files[0]!.path}" width="360"`,
    );
    expect(comment.body).toContain(
      `<img src="${base}${write.files[1]!.path}" width="360"`,
    );
    expect(comment.body).toContain(
      `**Foreman's screen lock on ${short}: 1 of 2 approved screens changed**`,
    );
    expect(comment.body).toContain("x 30 to 33 and y 40 to 41");
    expect(comment.body).toContain(`- \`${SETTINGS}\`, \`phone\``);
    expect(comments.checks).toEqual([]);
  });

  it("posts a match with no image write, from either caller", async () => {
    for (const caller of ["ingest", "backstop"] as const) {
      const { t, locks, images, comments, reports } = await setup();
      t.putHead(t.approvedScreens());
      expect(await reports.show(await locks.see(t.nodeId), caller)).toEqual({
        step: "posted",
        pullRequest: 7,
        comment: { posted: true },
      });
      expect(images.writes).toEqual([]);
      expect(comments.comments.map((c) => c.body.split("\n")[1])).toEqual([
        `**Foreman's screen lock on ${BUILD.slice(0, 7)}: every approved screen matches**`,
      ]);
    }
  });

  it("posts a refusal only for the ingest flow's call, and never for the backstop's", async () => {
    const { t, locks, images, comments, reports } = await setup();
    t.putHead(t.approvedScreens(), { renderer: null });
    const seen = await locks.see(t.nodeId);
    expect(seen.step).toMatchObject({ step: "refused", reason: "renderer_unknown" });
    expect(await reports.show(seen, "backstop")).toBeNull();
    expect(comments.comments).toEqual([]);
    expect(await reports.show(seen, "ingest")).toEqual({
      step: "posted",
      pullRequest: 7,
      comment: { posted: true },
    });
    expect(comments.comments[0]?.body).toContain(
      `Why: ${LOCK_REFUSAL_TEXT.renderer_unknown}.`,
    );
    expect(images.writes).toEqual([]);
  });

  it("posts nothing for a wait, a no-op or a step `lock` took without seeing", async () => {
    const { f, t, locks, images, comments, reports } = await setup();
    const waiting = await locks.see(t.nodeId);
    expect(waiting).toEqual({
      step: { nodeId: t.nodeId, step: "bundle_missing" },
      sight: null,
    });
    t.putHead(t.approvedScreens());
    expect(await locks.lock(t.nodeId)).toMatchObject({ step: "recorded" });
    const again = await locks.see(t.nodeId);
    expect(again.step).toEqual({ nodeId: t.nodeId, step: "already_recorded" });
    for (const seen of [waiting, again]) {
      expect(await reports.show(seen, "ingest")).toBeNull();
    }
    await f.setting("kill_switch", true);
    expect(await reports.show(await locks.see(t.nodeId), "ingest")).toBeNull();
    expect([images.writes, comments.comments]).toEqual([[], []]);
  });

  it("reads the switches again before it posts, and posts nothing while one is on", async () => {
    const { f, t, locks, images, comments, reports } = await setup();
    t.putHead([
      { screen: HOME, raster: solidRaster(375, 10, GREY) },
      { screen: SETTINGS },
    ]);
    const seen = await locks.see(t.nodeId);
    expect(seen.step).toMatchObject({ step: "recorded", outcome: "differs" });
    await f.setting("dry_run", true);
    expect(await reports.show(seen, "ingest")).toEqual({
      step: "skipped",
      reason: "dry_run",
    });
    await f.setting("kill_switch", true);
    expect(await reports.show(seen, "ingest")).toEqual({
      step: "skipped",
      reason: "kill_switch",
    });
    expect([images.writes, comments.comments]).toEqual([[], []]);
  });

  it("still posts the comment, with no image and a fixed sentence, when the images are refused, and reports both results", async () => {
    const { t, locks, images, comments, reports } = await setup();
    images.refuse = "GitHub answered the new reference with 422";
    comments.refuse = "GitHub answered the comment with 403";
    t.putHead([
      { screen: HOME, raster: solidRaster(375, 10, GREY) },
      { screen: SETTINGS },
    ]);
    expect(await reports.show(await locks.see(t.nodeId), "backstop")).toEqual({
      step: "posted",
      pullRequest: 7,
      images: { written: false, reason: "GitHub answered the new reference with 422" },
      comment: { posted: false, reason: "GitHub answered the comment with 403" },
    });
    expect(comments.comments).toHaveLength(1);
    expect(comments.comments[0]?.body).toContain(IMAGES_NOT_STORED);
    expect(comments.comments[0]?.body).not.toContain("<img");
  });

  it("skips a head whose CI run names no pull request, and reports a throw as failed, never as an error", async () => {
    const { f, t, locks, comments, reports } = await setup();
    t.putHead(t.approvedScreens());
    const seen = await locks.see(t.nodeId);
    const throwing = createScreenLockReports({
      store: f.store,
      screenLockImages: new FakeScreenLockImages(),
      qaReports: {
        postComment: () => Promise.reject(new Error("never shown")),
      },
      png: pngCodec,
    });
    expect(await throwing.show(seen, "ingest")).toEqual({ step: "failed" });
    const other = { ...seen, sight: { ...seen.sight!, headSha: "f".repeat(40) } };
    expect(await reports.show(other, "ingest")).toEqual({
      step: "skipped",
      reason: "no_pull_request",
    });
    expect(comments.comments).toEqual([]);
  });
});

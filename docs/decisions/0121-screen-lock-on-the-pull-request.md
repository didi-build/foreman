# 0121. Show the screen lock's result on the pull request, with the images

- **Status:** accepted on 2026-12-14, when the pull request that added it merged (PR 324). Proposed on 2026-12-10 (D-556). Didi answered the three choices on 2026-12-14: A for all three ("A, A, A"), so a comment in the conversation, the images committed to a side reference, and the QA App's comment permission. Merging the pull request that adds this ADR accepts it. Each slice of the build plan is its own pull request. Slice 1, the post, is built (D-557).
- **Date:** 2026-12-10
- **Related:** N-123, D-160, D-348, D-365, D-513, D-522, D-546, D-550, D-551, D-556, O-89, O-108, [ADR 0120](./0120-design-track-built-screens.md) section 6.6 and build plan item 7

## Summary for Didi

**What you get**

- On a design item's pull request, Foreman posts one comment each time the screen lock checks a new commit.
- For each approved screen that changed: the approved image and this commit's image side by side, with the changed area outlined in both. Screens that match are listed by name only.
- When the lock could not check a commit (for example, CI drew it with another browser), the comment says why, in the lock's fixed words.
- Plain code writes it, with no model. Nothing waits on it: it never blocks a move or the merge.

**Three choices (recommended first)**

1. **Where it shows.**
   - A (recommended): a comment in the pull request's conversation, like QA's verdict comments. It is where you already read the pull request, and what you asked for in step 1.
   - B: a check on the commit. It sits in the list of checks, which is easy to miss.
2. **How the images get there.**
   - A (recommended): Foreman commits the PNGs to a side reference in the project's repository (not a branch), and the comment links them by commit. This is how the foreman-app PR 10 comment was made by hand on 2026-12-09. Project repositories are public (D-348), so the images show for anyone, and they show nothing CI's public artifacts do not already show. It uses the Contents write the runner App already has for merges, narrowed to one repository for one post.
   - B: no images. The comment gives the screen names, the changed area in numbers, and links to the two CI runs, whose zip files you download.
3. **Who posts the comment.**
   - A (recommended): the QA App's existing comment permission (Pull requests write, D-522), narrowed to one repository for one post. The comment's title says it is Foreman's screen lock, not QA's review. No new permission.
   - B: add Pull requests write to the runner App. That is a settings change you make on GitHub.

If you agree with all three recommendations, answer "A".

## Context

**The gap (N-123).** Didi cannot see what the visual check found. Since ADR 0120 the visual check is the screen lock (D-546, D-550): plain code that requires every approved screen to render pixel for pixel the same at each later head. It records one `visual_comparison` per head, with each locked screen and render as `match` or `differs`, a fixed finding (not rendered, another size, other pixels) and, for other pixels, the changed area as a box. The Designer's fix round reads it. Nothing shows it to Didi. On form-trial PR 12 (2026-12-06), Didi sent an item back without seeing what differed.

**What step 1 showed.** On foreman-app PR 10 (2026-12-09), a hand-made comment showed 12 image pairs. The PNGs were committed to a branch with no parent and linked by their raw address at that commit. Didi asked for comments on the pull request instead of a side-by-side page.

**What exists.**

- The runner posts QA's verdict on the pull request as a check run and a comment, each with a QA App token minted for one repository and one permission (D-160, D-513, D-522, `src/adapters/github/qa-reports.ts`). The posts are fixed text plus data, never retried, and never read by a guard.
- The runner App has Contents write for its merge (D-365), Checks read and Pull requests read. Each merge token is narrowed to one repository and `contents: write` (`src/adapters/github/merge-tokens.ts`).
- Every project repository is public (D-348).
- The approved screens' PNGs are in the `screens` artifact of the commit Didi approved. The lock already reads them to find the changed area (ADR 0120 section 6.6). GitHub keeps artifacts 90 days unless a repository sets less.
- A link to a GitHub artifact downloads a zip. It cannot be shown as an image in a comment.

## Decision

As recommended in the summary: Didi chose A for all three choices on 2026-12-14.

### 1. When Foreman posts

Once for each head the lock checks, right after it checks it:

- **A recorded result** (`match` or `differs`): the lock writes it once per head (D-546 point 4), so the comment follows that write, from the ingest flow or the reconcile backstop, whichever records it.
- **A refusal**: the lock records nothing for it, and the reconcile backstop asks again on later passes. So only the ingest flow's call, when CI's end on that head is recorded, posts a refusal. The backstop's repeat calls post nothing.
- **Waits and no-ops** (`bundle_missing`, `no_locked_screens`, `already_recorded` and the rest) post nothing.

The kill switch and dry run post nothing. A post that fails is reported in the flow's result and never retried, as D-513 does for QA's posts.

### 2. What the comment says

- A first line with the result: every approved screen matches, how many changed, or that the lock could not check this commit. It names the commit by its short hash.
- One sentence on what the lock is: Foreman compares each screen Didi approved, pixel for pixel, with CI's drawing at this commit. Plain code, no model.
- For each screen and render that differs: its name, the fixed finding, and a two-column table, approved and this commit, each image shown at most 360 pixels wide.
  - Other pixels: both images, with the changed area outlined in both (a 2-pixel box in one fixed colour, drawn by the runner).
  - Another size: both images, no outline.
  - Not rendered: the approved image only.
  - When GitHub no longer holds the approved artifact: this commit's image only, and a fixed sentence saying the approved image is no longer kept by GitHub.
- The matching screens, by name, in a collapsed list.
- For a refusal: the lock's fixed refusal text (`LOCK_REFUSAL_TEXT`), and no images.
- A hidden marker, `<!-- foreman-screen-lock -->`, like QA's comment marker.

Its words are fixed text plus the screen ids and render names from CI's checked manifest, short commit hashes and numbers. As in D-513, `<` is escaped, `@` cannot mention anyone, and the comment is cut to a fixed length. The only links are the image addresses the runner builds itself from the repository's name and the image commit's hash.

### 3. Where the images live

- **One Git reference per pull request** in the project's repository: `refs/foreman/screen-lock/<pull request number>`. It is not a branch. It does not show in the branch list and does not start CI, whose workflows run on pull requests and on pushes to `main`. The receiver records no evidence from pushes (`src/core/github-ingest.ts`).
- **Each post adds one commit** whose parent is the previous post's commit, and whose files are only that post's PNGs. So every earlier comment's images stay reachable. The runner writes it with GitHub's Git data API: the files, a tree, a commit, then it creates or moves the reference.
- **The comment links each image** as `https://raw.githubusercontent.com/didi-build/<repository>/<commit hash>/<file>`. A link pinned to a commit never changes.
- **The token:** the runner App's Contents write (D-365), minted for one repository and one post through a port of its own, like the merge token's, so no other code can use it. This is a second use of a permission the App already has, not a new permission.
- **Only checked images are written:** each PNG matches CI's manifest (its SHA-256, it decodes, its size) before the runner draws on it or writes it, as the lock already checks.
- **The references stay** after the merge, so the comments stay readable. They are small: a few images per head that changed. Removing them is a later cleanup if size ever matters.

### 4. Who posts

The runner, never a model, with a QA App token for one repository and `pull_requests: write` (`QA_REPORT_TOKEN_PERMISSIONS.comment`, D-522), through a poster shaped like `createGitHubQaReports`. A refused mint, a status other than 201 and a network failure are each a fixed reason in the result, never an error.

### 5. What does not change

The lock itself, its record, the guards, the Designer's fix round, QA's review, CI and the project kits. No migration, state, contract, App permission or model change.

## Constraints

- Plain code only. Nothing reads the comment or the images: they are never a guard's input and never block a move or the merge.
- No new account, credential, paid plan or App permission.
- Each token is narrowed to one repository and one permission, minted for one post, and never kept or logged.
- Images come only from CI's bundles, checked by the runner. The repositories are public (D-348), and screens hold sample content only, never real personal data.
- No change in the project repositories.

## How success is judged

- On the next design item in Finishing design, each head the lock checks gets one comment shortly after CI ends on it. From it, Didi can tell which screen changed and where, without Foreman's store or a zip download.
- No head gets two comments. The backstop never repeats a refusal's comment.
- Tests cover:
  - the comment builder: all match; one differs with an area; not rendered; another size; the approved image gone; a refusal; escaping; the length cap;
  - the outline, pixel by pixel;
  - the image writer against a fake GitHub: files, tree, commit, the reference created and then moved, a refused mint, a status other than 201;
  - the token port: it asks for exactly `contents: write` on one repository;
  - the flows: one post per head from ingest; recorded results only from the backstop; nothing under the kill switch or dry run.

## Reasons

- A comment is where Didi reads a pull request, and step 1 showed that image pairs in a comment answer "what changed?" at a glance.
- Committing the images to the project's own public repository needs no new account, storage or permission, and links pinned to a commit never break while the reference stays.
- The QA App already posts comments on these pull requests with a narrow token, so a second poster of the same shape adds no new access.
- Re-rendering the approved commit in CI (ADR 0120 build plan item 7) is not needed. The approved images are in the artifact the lock already reads, and the 90-day limit is far longer than an item's life.

## Consequences

- Didi sees every checked head's result on the pull request, with the images, while the item is still open.
- Each project repository gains one reference per design pull request, holding a few images per changed head.
- The pull request's conversation gets one more comment per checked head, as QA's verdicts already add one per round.

### What changes for earlier decisions

- **ADR 0120 build plan item 7:** CI does not also render the approved commit's screens. The runner reads the approved option's bundle at the capture commit, as section 6.6's changed area already does. So no kit or workflow change.
- **D-513:** it said the visual comparison run posts nothing. That run is gone (D-551). The lock now posts its own comment.
- **D-365:** the runner App's Contents write gets a second use: writing the lock's images to its own reference.
- **N-123:** answered with its option (a). Option (b), the result in Didi's escalation request, is not built, because the pull request is where Didi reviews the item.

## Build plan

1. **Foreman: the post.**
   - Code: `src/core/screen-lock-report.ts` (the pure comment builder and the outline), `src/adapters/github/screen-lock-images.ts` with its token port, the poster, and the calls in the ingest flow and the reconcile backstop.
   - Docs: the D-row, `docs/guards.md` and `docs/component-gallery.md`.
   - Tests as listed above.
   - Not privileged, and not model-facing. The comment's fixed words are Didi-facing, and merging approves them.
2. **Checked live** on the next design item that reaches Finishing design.

Later, and not in this ADR: the same images and comment for the two options when Didi picks (at capture), and ADR 0120's re-approval (item 8), which can reuse them.

## Risks

1. **GitHub may refuse a reference outside `refs/heads` and `refs/tags`.** Slice 1's tests use a fake, so the first live post shows it. The fallback is a branch. CI would still not start, since the project workflows run only on pull requests and on pushes to `main`, but the branch would show in the branch list, so it is Didi's call then.
2. **Comment count:** one per checked head. Items have a few heads in Finishing design and In QA review, like QA's rounds. If it is too many, a later change can skip a head where every screen matches, after one that also matched.
3. **Repository size:** a few hundred kilobytes per changed head, kept. Small next to a project's history.

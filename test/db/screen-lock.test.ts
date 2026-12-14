// Seam: database integration (docs/test-plan.md, ADR 0120 slice 4, D-546). The screen lock on the
// real Postgres store, as the factory_runner role: the role may record the lock's
// `visual_comparison`, two locks of the same head that race record it once, since the item's row
// is locked before the check, and the row read back from Postgres is the shape
// `readVisualComparison` reads. The merge guard of QA review reads it: a lock that matches lets
// QA's independent pass through, and one that differs refuses the merge. Two lock and post steps
// that race on one head post one comment on the pull request, since only the step that records
// posts (ADR 0121 slice 1, D-557). Synthetic images in a fake screenshot port and recording
// stand-ins for the image write and the comment post; no network.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  applyMigrations,
  readMigrations,
} from "../../src/adapters/store-postgres/migrate.ts";
import { FakeQaReports } from "../../src/adapters/github/qa-reports-fake.ts";
import { FakeScreenLockImages } from "../../src/adapters/github/screen-lock-images-fake.ts";
import { pngCodec } from "../../src/adapters/screenshots/png.ts";
import { createPostgresStore } from "../../src/adapters/store-postgres/store.ts";
import { readVisualComparison } from "../../src/core/guards/evidence.ts";
import { createLibrary } from "../../src/core/library.ts";
import { createScreenLockReports } from "../../src/core/screen-lock-report.ts";
import { createScreenLocks, screenLockRef } from "../../src/core/screen-lock.ts";
import type { Store } from "../../src/core/store.ts";
import { paintBox } from "../../src/core/visual-diff.ts";
import { createReconcileFixture } from "../reconcile-fixture.ts";
import { BUILD, LOCKED, setupLock } from "../screen-lock-fixture.ts";
import { adminUrl, createTestDatabase, dropTestDatabase } from "./database.ts";

const DB = `foreman_screen_lock_test_${process.pid}`;

describe.skipIf(!adminUrl)(
  "the screen lock on Postgres (database integration, ADR 0120 slice 4)",
  () => {
    let pool: pg.Pool;
    let store: Store;

    beforeAll(async () => {
      const url = createTestDatabase(DB);
      const owner = new pg.Pool({ connectionString: url, max: 1 });
      await applyMigrations(owner, readMigrations());
      await owner.end();
      pool = new pg.Pool({
        connectionString: url,
        max: 4,
        options: "-c role=factory_runner",
      });
      store = createPostgresStore(pool);
    });

    afterAll(async () => {
      await pool?.end();
      dropTestDatabase(DB);
    });

    async function setup(idPrefix: string, slug: string) {
      const f = await createReconcileFixture({ store, idPrefix, slug });
      const t = await setupLock(f);
      const locks = createScreenLocks({
        ...f.deps,
        screenshots: t.screenshots,
        png: pngCodec,
      });
      const rows = () =>
        store.listEvidence({ nodeId: t.nodeId, kind: "visual_comparison" });
      return { f, t, locks, rows };
    }

    /**
     * QA's independent pass on the build head as the merge guard reads it: CI green, the preview
     * check, and QA's pass verdict from a run on another model than the Designer's.
     */
    async function qaPassed(s: Awaited<ReturnType<typeof setup>>) {
      const [ci] = await store.listEvidence({
        nodeId: s.t.nodeId,
        kind: "ci_run",
        commitSha: BUILD,
      });
      await s.f.evidence(
        s.t.nodeId,
        "preview_check",
        { pass: true },
        { commitSha: BUILD },
      );
      const qa = await s.f.run(s.t.nodeId, "qa", 5, {
        model: "claude-opus-5-5",
        headSha: BUILD,
        endedAt: s.f.clock.now(),
        outcome: "success",
      });
      await s.f.evidence(
        s.t.nodeId,
        "qa_verdict",
        { verdict: "pass", findings: [], evidenceIds: [ci!.id] },
        { commitSha: BUILD, runId: qa.id },
      );
    }

    async function mergeGuard(s: Awaited<ReturnType<typeof setup>>) {
      const check = await createLibrary(s.f.deps).checkTransition({
        nodeId: s.t.nodeId,
        toState: "verifying_on_staging",
        trigger: { kind: "reconcile", ref: null },
        actor: { kind: "runner", id: "test" },
      });
      return check.guardReport.find((g) => g.name === "qa_verdict_independent_on_head");
    }

    it("records the lock once when two locks of the same head race, and reads it back as a visual comparison", async () => {
      const s = await setup("8f600000-0000-4000-8000", "lock-a");
      s.t.putHead(s.t.approvedScreens());
      const steps = await Promise.all([
        s.locks.lock(s.t.nodeId),
        s.locks.lock(s.t.nodeId),
      ]);
      expect(steps.map((step) => step.step).sort()).toEqual([
        "already_recorded",
        "recorded",
      ]);
      const recorded = await s.rows();
      expect(recorded.map((e) => [e.commitSha, e.ref, e.recordedBy, e.runId])).toEqual([
        [BUILD, screenLockRef(BUILD), "runner", null],
      ]);
      expect(readVisualComparison(recorded[0]!.payload)).toEqual({
        pass: true,
        outcome: "match",
        option: "a",
        components: LOCKED.map((screen) => ({
          component: screen,
          variant: "phone",
          result: "match",
          findings: [],
        })),
      });
      expect(recorded[0]!.payload).toMatchObject({ method: "pixel_exact" });
    });

    it("the merge guard of QA review reads the lock: a match lets QA's pass through, a differs refuses it", async () => {
      const matched = await setup("8f700000-0000-4000-8000", "lock-b");
      await qaPassed(matched);
      expect(await mergeGuard(matched)).toMatchObject({
        pass: false,
        detail: `no visual comparison on head ${BUILD}`,
      });
      matched.t.putHead(matched.t.approvedScreens());
      expect(await matched.locks.lock(matched.t.nodeId)).toMatchObject({
        outcome: "match",
      });
      expect(await mergeGuard(matched)).toMatchObject({
        pass: true,
        detail: `independent QA pass on head ${BUILD}`,
      });

      const differs = await setup("8f800000-0000-4000-8000", "lock-c");
      await qaPassed(differs);
      const [home, settings] = LOCKED as [string, string];
      differs.t.putHead([
        {
          screen: home,
          raster: paintBox(
            differs.t.approved(home),
            { x: 10, y: 10, width: 1, height: 1 },
            [0, 0, 0, 255],
          ),
        },
        { screen: settings },
      ]);
      expect(await differs.locks.lock(differs.t.nodeId)).toMatchObject({
        outcome: "differs",
      });
      expect(await mergeGuard(differs)).toMatchObject({
        pass: false,
        detail: `visual comparison failed on head ${BUILD}`,
      });
    });

    it("posts one comment when two lock and post steps race on one head: only the one that records posts (D-557)", async () => {
      const s = await setup("8f900000-0000-4000-8000", "lock-d");
      const [home, settings] = LOCKED as [string, string];
      s.t.putHead([
        {
          screen: home,
          raster: paintBox(
            s.t.approved(home),
            { x: 10, y: 10, width: 2, height: 2 },
            [0, 0, 0, 255],
          ),
        },
        { screen: settings },
      ]);
      const images = new FakeScreenLockImages();
      const comments = new FakeQaReports();
      const reports = createScreenLockReports({
        store,
        screenLockImages: images,
        qaReports: comments,
        png: pngCodec,
      });
      const step = async () => {
        const seen = await s.locks.see(s.t.nodeId);
        return { step: seen.step.step, report: await reports.show(seen, "ingest") };
      };
      const steps = await Promise.all([step(), step()]);
      expect(steps.sort((a, b) => a.step.localeCompare(b.step))).toEqual([
        { step: "already_recorded", report: null },
        {
          step: "recorded",
          report: {
            step: "posted",
            pullRequest: 7,
            images: { written: true, commitSha: images.writes[0]?.commitSha },
            comment: { posted: true },
          },
        },
      ]);
      expect(await s.rows()).toHaveLength(1);
      expect(images.writes).toHaveLength(1);
      expect(comments.comments.map((c) => c.pullRequest)).toEqual([7]);
    });
  },
);

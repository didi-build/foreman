// Seam: Didi's tap on "Create project" in the app as the runner takes it (ADR 0139), through the
// flow of the app's taps and the reconcile pass, on the memory store with the fakes of Cloudflare,
// GitHub and DNS. The New project form itself runs. Its rules are in test/new-project.test.ts.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import { run as fromAppFlow } from "../../flows/build-from-chat.ts";
import { run as reconcileFlow } from "../../flows/reconcile.ts";
import type { ProjectTap } from "../../src/core/project-proposals.ts";
import type { StagingCheckResult } from "../../src/core/staging.ts";
import { createFlowFixture } from "./flow-fixture.ts";

const SLUG = "garden-notes";
const PROPOSAL = {
  slug: SLUG,
  displayName: "Garden Notes",
  purpose: "Shared notes for a garden club.",
  collectsPersonalData: true,
  objectStorage: true,
  idea: { title: "Share notes", opening: "An app for my garden club" },
};

async function tapped() {
  const f = await createFlowFixture();
  await f.live();
  const tap: ProjectTap = { messageId: randomUUID(), tries: 1, events: [] };
  f.tappedProjects.push({ tap, proposal: PROPOSAL });
  const site: { answers: StagingCheckResult } = {
    answers: { result: "no_result", reason: "unreachable" },
  };
  f.deps.stagingChecker = { check: async () => site.answers };
  const step = async () => {
    const [{ messageId, ...rest } = { messageId: "" }] = (await fromAppFlow(f.deps))
      .projects;
    expect(messageId).toBe(tap.messageId);
    return rest;
  };
  return { f, tap, site, step, kinds: () => tap.events.map(({ kind }) => kind) };
}

describe("a tap on Create project", () => {
  it("makes the project with the card's values, then sees the address and the site", async () => {
    const { f, site, step, kinds } = await tapped();
    expect(await step()).toEqual({ outcome: "set_up" });
    expect(kinds()).toEqual(["started", "storage", "repository", "recorded", "set_up"]);
    expect(await f.store.getProjectBySlug(SLUG)).toMatchObject({
      name: "Garden Notes",
      objectStorage: true,
    });
    expect(f.projectRepositories.generated).toEqual([
      { name: SLUG, description: PROPOSAL.purpose },
    ]);
    expect(f.bootstrap.restartInputs).toEqual([
      { displayName: "Garden Notes", collectsPersonalData: true },
    ]);

    expect(await step()).toEqual({ outcome: "waits" });
    f.publicNames.inUseNames.add(`${SLUG}.didi.build`);
    await step();
    await step();
    expect(kinds().slice(5)).toEqual(["address"]);
    site.answers = { result: "pass", servedCommitSha: "a".repeat(40) };
    expect(await step()).toEqual({ outcome: "made" });
    expect((await fromAppFlow(f.deps)).projects).toEqual([]);
    expect(f.projectRepositories.generated).toHaveLength(1);
  });

  it("is taken by the reconcile pass when no flow was started", async () => {
    const { f, tap } = await tapped();
    expect((await reconcileFlow(f.deps)).projectTaps).toEqual([
      { messageId: tap.messageId, outcome: "set_up" },
    ]);
  });

  it.each(["kill_switch", "dry_run"])("is kept while %s is on", async (key) => {
    const { f, kinds, step } = await tapped();
    await f.setting(key, true);
    expect((await fromAppFlow(f.deps)).projects).toEqual([]);
    expect(kinds()).toEqual([]);
    await f.setting(key, false);
    expect(await step()).toEqual({ outcome: "set_up" });
  });

  it("goes on by itself when Foreman was paused in the middle", async () => {
    const { f, kinds, step } = await tapped();
    const { createFile } = f.projectSettings;
    f.projectSettings.createFile = async (request) => {
      await f.setting("kill_switch", true);
      return createFile(request);
    };
    expect(await step()).toEqual({ outcome: "waits" });
    expect(kinds()).toEqual(["started", "storage"]);
    await f.setting("kill_switch", false);
    // Another flow may still be at it.
    expect(await step()).toEqual({ outcome: "waits" });
    f.advanceMinutes(15);
    expect(await step()).toEqual({ outcome: "set_up" });
    expect(kinds().filter((kind) => kind === "storage")).toHaveLength(1);
  });

  it("stops for good when the name is taken, and makes nothing", async () => {
    const { f, step } = await tapped();
    f.publicNames.inUseNames.add(`${SLUG}.didi.build`);
    expect(await step()).toEqual({ outcome: "stopped", reason: "name_in_use" });
    expect(await step()).toEqual({ outcome: "waits" });
    expect(f.projectRepositories.generated).toEqual([]);
    expect(await f.store.getProjectBySlug(SLUG)).toBeNull();
  });

  it("stops when the repository's setup failed, and the next try starts it again", async () => {
    const { f, tap, site, step } = await tapped();
    await step();
    f.bootstrap.finish(SLUG, "failure");
    expect(await step()).toEqual({ outcome: "stopped", reason: "no_setup" });
    expect(await step()).toEqual({ outcome: "waits" });
    expect(f.bootstrap.restartInputs).toHaveLength(1);
    tap.tries = 2;
    expect(await step()).toEqual({ outcome: "set_up" });
    expect(f.bootstrap.restartInputs).toHaveLength(2);
    expect(f.projectRepositories.generated).toHaveLength(1);
    site.answers = { result: "pass", servedCommitSha: "a".repeat(40) };
    expect(await step()).toEqual({ outcome: "made" });
  });

  it("stops after an hour without a site, and still sees one that comes late", async () => {
    const { f, site, step } = await tapped();
    await step();
    f.bootstrap.finish(SLUG, "success");
    f.advanceMinutes(59);
    expect(await step()).toEqual({ outcome: "waits" });
    f.advanceMinutes(1);
    expect(await step()).toEqual({ outcome: "stopped", reason: "too_slow" });
    site.answers = { result: "pass", servedCommitSha: "a".repeat(40) };
    expect(await step()).toEqual({ outcome: "made" });
  });

  it("does not hold up another tap when one fails", async () => {
    const { f, tap } = await tapped();
    f.tappedProjects.push({
      tap: { ...tap, messageId: "second", events: [] },
      proposal: { ...PROPOSAL, slug: "plant-notes" },
    });
    const { begin } = f.deps.projectTaps;
    f.deps.projectTaps.begin = async (given, ...rest) => {
      if (given.messageId === tap.messageId) throw new Error("broken");
      return begin(given, ...rest);
    };
    expect((await fromAppFlow(f.deps)).projects).toMatchObject([
      { outcome: "failed" },
      { messageId: "second", outcome: "set_up" },
    ]);
  });
});

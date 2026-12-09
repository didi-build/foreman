// Seam: unit, the screen lock's guard (ADR 0120, D-550) on the memory store with the real guard
// registry. The lock's record itself is made by src/core/screen-lock.ts (test/screen-lock.test.ts);
// here it is written as the runner writes it, and the guard reads only that.
import { describe, expect, it } from "vitest";

import { LOCK_FINDING_TEXT, screenLockRef } from "../screen-lock.ts";
import type { Json } from "../store.ts";
import { LOCK_GUARD, MAX_NAMED_SCREENS, finishingStates } from "./lock.ts";
import { HEAD, OLD, fixture, type Fixture } from "./testing.ts";
import type { Contracts } from "../contracts.ts";

const entry = (screen: string, render: string, differs = false): Json => ({
  component: screen,
  variant: render,
  result: differs ? "differs" : "match",
  findings: differs ? [{ what: LOCK_FINDING_TEXT.pixels_differ, specLine: "" }] : [],
});

const lock = (entries: Json[], overrides: Record<string, Json> = {}): Json => {
  const pass = entries.every((e) => (e as { result: string }).result === "match");
  return {
    method: "pixel_exact",
    pass,
    outcome: pass ? "match" : "differs",
    option: "a",
    optionCommitSha: OLD,
    components: entries,
    ...overrides,
  };
};

/** The runner's lock on a head, under its own ref. */
const record = (f: Fixture, sha: string, payload: Json, extra = {}) =>
  f.evidence("visual_comparison", sha, payload, { ref: screenLockRef(sha), ...extra });

describe("approved_screens_locked_on_head (unit: guards on the memory store, ADR 0120, D-550)", () => {
  it("passes when the runner's lock on the head says every approved screen matches", async () => {
    const f = await fixture({ track: "design", state: "finishing_design" });
    await f.ci(HEAD, "success", []);
    const id = await record(f, HEAD, lock([entry("login/sign-in", "phone")]));
    expect(await f.check(LOCK_GUARD)).toMatchObject({
      pass: true,
      evidenceIds: [id],
      detail: `every approved screen renders as approved on head ${HEAD}`,
    });
  });

  it("refuses with no head, and with no lock recorded on the head yet", async () => {
    const f = await fixture({ track: "design", state: "finishing_design" });
    expect((await f.check(LOCK_GUARD)).detail).toMatch(/no linked pull request/);
    await f.ci(OLD, "success", []);
    await record(f, OLD, lock([entry("login/sign-in", "phone")]));
    // A new head: the older head's lock does not count.
    await f.ci(HEAD, "success", []);
    expect(await f.check(LOCK_GUARD)).toMatchObject({
      pass: false,
      evidenceIds: [],
      detail: `no screen lock recorded on head ${HEAD}`,
    });
  });

  it("refuses naming each changed screen and render, and not the ones that match", async () => {
    const f = await fixture({ track: "design", state: "finishing_design" });
    await f.ci(HEAD, "success", []);
    await record(
      f,
      HEAD,
      lock([
        entry("login/sign-in", "phone", true),
        entry("login/forgot", "phone"),
        entry("login/sign-in", "dark", true),
      ]),
    );
    expect(await f.check(LOCK_GUARD)).toMatchObject({
      pass: false,
      detail: `approved screens changed on head ${HEAD}: login/sign-in (phone), login/sign-in (dark)`,
    });
  });

  it("names at most 20 changed screens and counts the rest", async () => {
    const f = await fixture({ track: "design", state: "finishing_design" });
    await f.ci(HEAD, "success", []);
    const many = Array.from({ length: MAX_NAMED_SCREENS + 2 }, (_, i) =>
      entry(`s/${i}`, "phone", true),
    );
    await record(f, HEAD, lock(many));
    expect((await f.check(LOCK_GUARD)).detail).toMatch(/ and 2 more$/);
  });

  it("reads only the runner's own lock: never an agent's record, another ref or another method", async () => {
    const f = await fixture({ track: "design", state: "finishing_design" });
    await f.ci(HEAD, "success", []);
    const passing = lock([entry("login/sign-in", "phone")]);
    // An agent's words never count.
    await record(f, HEAD, passing, { recordedBy: "agent" });
    expect((await f.check(LOCK_GUARD)).pass).toBe(false);
    // Nor a comparison under another ref, such as QA's old visual run's.
    await f.evidence("visual_comparison", HEAD, passing);
    expect((await f.check(LOCK_GUARD)).pass).toBe(false);
    // The runner's ref with another method is not the lock.
    await record(f, HEAD, { ...(passing as object), method: "model" });
    expect((await f.check(LOCK_GUARD)).detail).toBe("malformed screen lock payload");
    await record(f, HEAD, passing);
    expect((await f.check(LOCK_GUARD)).pass).toBe(true);
  });

  it("refuses a lock it cannot read, and one that says pass but not match", async () => {
    const f = await fixture({ track: "design", state: "finishing_design" });
    await f.ci(HEAD, "success", []);
    await record(f, HEAD, { method: "pixel_exact", pass: true });
    expect((await f.check(LOCK_GUARD)).detail).toBe("malformed screen lock payload");
    await record(f, HEAD, lock([], { pass: true, outcome: "differs" }));
    expect((await f.check(LOCK_GUARD)).pass).toBe(false);
  });

  it("reads the latest lock on the head", async () => {
    const f = await fixture({ track: "design", state: "finishing_design" });
    await f.ci(HEAD, "success", []);
    await record(f, HEAD, lock([entry("login/sign-in", "phone", true)]));
    await record(f, HEAD, lock([entry("login/sign-in", "phone")]));
    expect((await f.check(LOCK_GUARD)).pass).toBe(true);
  });
});

describe("finishingStates (unit)", () => {
  it("is the states whose move forward the lock's guard holds, from the contracts", () => {
    const contracts = {
      transitions: [
        { from: "finishing_design", to: "in_qa_review", guards: [LOCK_GUARD] },
        { from: "in_qa_review", to: "done", guards: ["ci_green_on_head"] },
        { from: "any", to: "escalated", guards: [LOCK_GUARD], escalation: true },
      ],
    } as unknown as Pick<Contracts, "transitions">;
    expect([...finishingStates(contracts)]).toEqual(["finishing_design"]);
  });
});

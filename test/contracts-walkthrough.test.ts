// Seam: the real contracts through the library (ADR 0105 success check 3). Loads the files
// through the adapter, validates them with zero problems, and walks a work item through the
// code track and the design track on the memory store with fake guards, plus escalation from
// a working state and the return to it.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { loadContractFiles } from "../src/adapters/contracts-file/load.ts";
import { validateContracts, type GuardRegistry } from "../src/core/contracts.ts";
import { createLibrary, type Clock, type IdSource } from "../src/core/library.ts";
import { createMemoryStore } from "../src/core/memory-store.ts";
import type { Track } from "../src/core/store.ts";
import { GUARD_NAMES } from "../src/core/guards/index.ts";

const PROJECT = "00000000-0000-4000-8000-000000000001";
const RUNNER = { kind: "runner" as const, id: "runner" };
const RECONCILE = { kind: "reconcile" as const, ref: null };

/** Every guard passes, so the walk exercises only the contracts' legal moves. */
const GUARDS: GuardRegistry = Object.fromEntries(
  GUARD_NAMES.map((name) => [
    name,
    async () => ({ name, pass: true, evidenceIds: [] }),
  ]),
);

function fixedClock(): Clock {
  let tick = 0;
  return { now: () => new Date(Date.UTC(2026, 9, 29, 0, 0, tick++)) };
}

function sequentialIds(): IdSource {
  let n = 0;
  return { next: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}` };
}

async function setup() {
  const loaded = loadContractFiles("c".repeat(40));
  const { contracts, problems } = validateContracts(loaded.raw, GUARD_NAMES);
  expect(problems).toEqual([]);
  expect(contracts).toBeDefined();
  const store = createMemoryStore();
  const clock = fixedClock();
  await store.insertProject({
    id: PROJECT,
    slug: "rehearsal",
    name: "Rehearsal",
    repo: "didi-build/rehearsal",
    linearProjectId: null,
    galleryPathOverride: null,
    privilegedPathsExtra: [],
    prodRequiresApproval: false,
    stagingUrl: null,
    deployTarget: "cloudflare",
    createdAt: clock.now(),
  });
  for (const [key, value] of [
    ["kill_switch", false],
    ["dry_run", false],
  ] as const) {
    await store.setSetting({ key, value, updatedBy: "test", updatedAt: clock.now() });
  }
  const library = createLibrary({
    store,
    contracts: contracts as NonNullable<typeof contracts>,
    guards: GUARDS,
    clock,
    ids: sequentialIds(),
  });
  return { library, store };
}

type LibraryOf = Awaited<ReturnType<typeof setup>>["library"];

/**
 * Walks the node through `states`. The way back out of an escalation is a runner-only move
 * (O-54), so a step from an escalated state to a working one is asked for as the escalation's
 * runner step asks for it, and the way into Done as the staging step asks for it, naming the
 * staging check's of its two runner-only ways (D-307, D-449, O-166). `from` is the node's state
 * before the first step.
 */
async function walk(
  library: LibraryOf,
  nodeId: string,
  states: string[],
  from?: string,
): Promise<void> {
  let previous = from;
  for (const toState of states) {
    const back =
      previous?.startsWith("escalated") === true && !toState.startsWith("escalated");
    const result = await library.requestTransition({
      nodeId,
      toState,
      trigger: RECONCILE,
      actor: RUNNER,
      blockedReason: toState.startsWith("escalated") ? "stuck" : undefined,
      ...(back ? { runnerOnly: true as const } : {}),
      ...(toState === "done"
        ? {
            runnerOnly: true as const,
            guardedBy: "staging_check_on_merge_commit",
          }
        : {}),
    });
    expect(result.outcome, `move to ${toState}: ${result.reason ?? ""}`).toBe(
      "applied",
    );
    previous = toState;
  }
}

const newItem = (
  library: LibraryOf,
  track: Track,
  state: string,
  blockedReason?: string,
) =>
  library.createNode({
    projectId: PROJECT,
    type: "work_item",
    track,
    state,
    ownerRole: "runner",
    title: "An item",
    agentReady: true,
    blockedReason,
  });

describe("the real contracts drive the library (contract walkthrough, ADR 0105)", () => {
  it("content hash is stable across loads and is a sha256", () => {
    const first = loadContractFiles("c".repeat(40));
    const second = loadContractFiles("c".repeat(40));
    expect(first.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(first.contentHash).toBe(second.contentHash);
    expect(first.files).toEqual(["code.yaml", "design.yaml", "escalation.yaml"]);
  });

  it("walks the code track from Blocked to Done, with the QA fail loop", async () => {
    const { library } = await setup();
    const node = await newItem(library, "code", "blocked", "waits on the design item");
    await walk(library, node.id, [
      "ready_for_dev",
      "in_development",
      "in_qa_review",
      "in_development", // the QA fail loop
      "in_qa_review",
      "verifying_on_staging",
      "done",
    ]);
  });

  it("walks the design track from Ready for design exploration to Done", async () => {
    const { library } = await setup();
    const node = await newItem(library, "design", "ready_for_design_exploration");
    await walk(library, node.id, [
      "in_design_exploration",
      "waiting_for_didi",
      "in_design_exploration", // Didi asked for changes (fallback move)
      "waiting_for_didi",
      "finishing_design", // Didi approved: Finishing design replaces the spec and build (D-550)
      "in_qa_review",
      "finishing_design", // the QA fail loop goes back to Finishing design
      "in_qa_review",
      "verifying_on_staging",
      "finishing_design", // the failed staging check (fallback move)
      "in_qa_review",
      "verifying_on_staging",
      "done",
    ]);
  });

  it("has no Writing spec or Building components, and one redo and one cancel out of Finishing design (D-550)", () => {
    const { contracts } = validateContracts(
      loadContractFiles("c".repeat(40)).raw,
      GUARD_NAMES,
    );
    if (!contracts) throw new Error("the contracts do not validate");
    expect(Object.keys(contracts.states)).not.toContain("writing_spec");
    expect(Object.keys(contracts.states)).not.toContain("building_components");
    expect(contracts.states.finishing_design).toMatchObject({
      label: "Finishing design",
      owner: "Designer",
    });
    const out = contracts.transitions.filter(
      (t) => !t.escalation && t.from === "finishing_design",
    );
    expect(out.map((t) => [t.to, [...t.guards].sort()])).toEqual([
      [
        "in_qa_review",
        [
          "approved_screens_locked_on_head",
          "ci_green_on_head",
          "no_failed_qa_verdict_on_head",
          "option_folders_removed",
        ],
      ],
      ["ready_for_design_exploration", ["council_redo_recorded"]],
      ["cancelled", ["cancel_recorded"]],
    ]);
    const into = contracts.transitions.filter(
      (t) => !t.escalation && t.to === "finishing_design",
    );
    expect(into.map((t) => [t.from, t.guards])).toEqual([
      ["waiting_for_didi", ["approval_recorded"]],
      ["in_qa_review", ["qa_failed_with_findings", "not_third_failed_round"]],
      ["verifying_on_staging", ["staging_check_failed"]],
    ]);
  });

  it("escalates from In development to the Council and returns to In development", async () => {
    const { library, store } = await setup();
    const node = await newItem(library, "code", "ready_for_dev");
    await walk(library, node.id, ["in_development", "escalated_to_council"]);
    expect((await store.getNode(node.id))?.blockedReason).toBe("stuck");
    // Asked for by anything but the escalation's runner step, the way back is refused (O-54).
    expect(
      await library.requestTransition({
        nodeId: node.id,
        toState: "in_development",
        trigger: RECONCILE,
        actor: RUNNER,
      }),
    ).toMatchObject({ outcome: "rejected", reason: "runner_only_move" });
    await walk(library, node.id, ["in_development"], "escalated_to_council");
    expect((await store.getNode(node.id))?.state).toBe("in_development");
  });

  it("escalates on to Didi and still returns to the working state", async () => {
    const { library } = await setup();
    const node = await newItem(library, "design", "ready_for_design_exploration");
    await walk(library, node.id, [
      "in_design_exploration",
      "escalated_to_council",
      "escalated_to_didi",
      "in_design_exploration",
    ]);
  });

  it("rejects a return to a state the item did not come from", async () => {
    const { library } = await setup();
    const node = await newItem(library, "code", "ready_for_dev");
    await walk(library, node.id, ["in_development", "escalated_to_council"]);
    const wrong = await library.requestTransition({
      nodeId: node.id,
      toState: "ready_for_dev",
      trigger: RECONCILE,
      actor: RUNNER,
    });
    expect(wrong).toMatchObject({ outcome: "rejected", reason: "illegal_move" });
  });

  it.each(["infra", "docs"] as const)(
    "escalates a %s item and returns it to In development",
    async (track) => {
      const { library, store } = await setup();
      const node = await newItem(library, track, "ready_for_dev");
      await walk(library, node.id, [
        "in_development",
        "escalated_to_council",
        "escalated_to_didi",
        "in_development",
      ]);
      expect((await store.getNode(node.id))?.state).toBe("in_development");
    },
  );

  it.each(["return", "any", "toString", "__proto__"])(
    "rejects a request to move to %s, which is not a state",
    async (toState) => {
      const { library, store } = await setup();
      const node = await newItem(library, "code", "ready_for_dev");
      await walk(library, node.id, ["in_development", "escalated_to_council"]);
      const result = await library.requestTransition({
        nodeId: node.id,
        toState,
        trigger: RECONCILE,
        actor: RUNNER,
      });
      expect(result).toMatchObject({ outcome: "rejected", reason: "illegal_move" });
      expect((await store.getNode(node.id))?.state).toBe("escalated_to_council");
    },
  );

  it("refuses to create a work item in another track's entry state", async () => {
    const { library } = await setup();
    await expect(
      newItem(library, "code", "ready_for_design_exploration"),
    ).rejects.toThrow(/no move for the code track/);
    await expect(newItem(library, "design", "ready_for_dev")).rejects.toThrow(
      /no move for the design track/,
    );
  });

  it("rejects a move whose tracks do not include the node's track", async () => {
    const { library } = await setup();
    const code = await newItem(library, "code", "blocked", "waits");
    await walk(library, code.id, ["ready_for_dev", "in_development", "in_qa_review"]);
    const crossTrack = await library.requestTransition({
      nodeId: code.id,
      toState: "finishing_design",
      trigger: RECONCILE,
      actor: RUNNER,
    });
    expect(crossTrack).toMatchObject({ outcome: "rejected", reason: "illegal_move" });
  });
});

describe("the contracts-file loader (contract walkthrough, ADR 0105)", () => {
  const STATE = "    label: Done\n    owner: Runner\n";

  function dir(files: Record<string, string>): string {
    const path = mkdtempSync(join(tmpdir(), "foreman-contracts-"));
    for (const [name, text] of Object.entries(files))
      writeFileSync(join(path, name), text);
    return path;
  }

  const problemsIn = (files: Record<string, string>) =>
    validateContracts(loadContractFiles("c".repeat(40), dir(files)).raw, GUARD_NAMES)
      .problems;

  it("reports a state declared in two files", () => {
    const state = `states:\n  done:\n${STATE}`;
    expect(
      problemsIn({ "code.yaml": `part: code\n${state}`, "design.yaml": state }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("declared in both code.yaml and design.yaml"),
      ]),
    );
  });

  it("marks escalation by file name only: a code file cannot claim it", () => {
    const text = [
      "part: code",
      "states:",
      "  done:",
      STATE.trimEnd(),
      "transitions:",
      "  - from: any",
      "    to: done",
      "    guards: []",
      "    escalation: true",
    ].join("\n");
    const all = problemsIn({ "code.yaml": text }).join("\n");
    expect(all).toContain("unknown field escalation");
    expect(all).toContain("only for escalation.yaml");
  });

  it("keeps a __proto__ state id so the validator reports it", () => {
    const text = `states:\n  __proto__:\n${STATE}`;
    expect(problemsIn({ "code.yaml": text })).toEqual(
      expect.arrayContaining([expect.stringContaining("state id __proto__")]),
    );
  });

  it("turns a file that is not a mapping into a problem, not a crash", () => {
    expect(problemsIn({ "code.yaml": "- just\n- a list\n" })).toEqual(
      expect.arrayContaining([expect.stringContaining("code.yaml: must be a mapping")]),
    );
  });

  it("throws on a YAML syntax error, naming the file", () => {
    const path = dir({ "code.yaml": "states: [unclosed\n" });
    expect(() => loadContractFiles("c".repeat(40), path)).toThrow(
      /code\.yaml is not valid YAML/,
    );
  });
});

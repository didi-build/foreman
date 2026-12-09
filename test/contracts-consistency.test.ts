// Seam: contract consistency (ADR 0105, build plan M2.1). Parses the three transition tables
// in docs/spec.md section 9 and compares each with its contract file, and Machine 1's state table
// in section 3 with contracts/machine-1/idea.yaml (M3.6). A move in one and not
// the other fails, as does a state label the contracts do not know. Guards and evidence stay
// prose; people review those.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import {
  MACHINE_1_DIR,
  MACHINE_2_DIR,
  loadAllContractFiles,
  loadContractFiles,
} from "../src/adapters/contracts-file/load.ts";
import { validateContracts } from "../src/core/contracts.ts";
import { GUARD_NAMES } from "../src/core/guards/index.ts";

const PAIRS: { file: string; heading: string }[] = [
  { file: "code.yaml", heading: "Code, infrastructure and docs tracks" },
  { file: "design.yaml", heading: "Design track" },
  { file: "escalation.yaml", heading: "Escalation" },
];

/**
 * Moves the spec describes only in a row's prose fallback, not as a table row. Each is pinned
 * here with the row it comes from and the spec's own words, and the files' fallback_move set
 * must equal this list exactly, so a fallback move can be neither invented nor lost.
 */
const FALLBACK_MOVES: { file: string; move: string; row: string; words: string }[] = [
  {
    file: "code.yaml",
    move: "verifying_on_staging->in_development",
    row: "Verifying on staging to Done",
    words: "if the check fails, the item goes back to In development",
  },
  {
    file: "design.yaml",
    move: "waiting_for_didi->in_design_exploration",
    row: "Waiting for Didi to Finishing design",
    words:
      "if Didi asks for changes or rejects, the item returns to In design exploration",
  },
  {
    file: "design.yaml",
    move: "verifying_on_staging->finishing_design",
    row: "Verifying on staging to Done",
    words: "if the check fails, the item goes back to Finishing design",
  },
];

/** Label to state id, from the validated contracts plus the two escalation phrases. */
function labelMap(): Map<string, string> {
  const loaded = loadContractFiles("0".repeat(40));
  const { contracts, problems } = validateContracts(loaded.raw, GUARD_NAMES);
  if (problems.length > 0) throw new Error(problems.join("; "));
  const map = new Map<string, string>();
  for (const [id, state] of Object.entries(contracts?.states ?? {})) {
    map.set(state.label ?? id, id);
  }
  map.set("Any state", "any");
  map.set("the state it came from", "return");
  return map;
}

/** The rows of the markdown table that follows a bold heading in section 9, as cell lists. */
function tableRows(heading: string): string[][] {
  const spec = readFileSync("docs/spec.md", "utf8");
  const start = spec.indexOf("\n## 9.");
  const end = spec.indexOf("\n## 10.", start);
  if (start < 0 || end < 0) throw new Error("docs/spec.md section 9 not found");
  const section = spec.slice(start, end);
  const headingAt = section.indexOf(`**${heading}**`);
  if (headingAt < 0) throw new Error(`heading ${heading} not found in section 9`);
  const lines = section.slice(headingAt).split("\n");
  const rows: string[][] = [];
  let inTable = false;
  for (const line of lines.slice(1)) {
    if (!line.startsWith("|")) {
      if (inTable) break;
      continue;
    }
    inTable = true;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    const first = cells[0] ?? "";
    if (first === "Transition" || /^-+$/.test(first)) continue;
    rows.push(cells);
  }
  if (rows.length === 0) throw new Error(`no rows under ${heading}`);
  return rows;
}

const tableCells = (heading: string): string[] =>
  tableRows(heading).map((cells) => cells[0] ?? "");

/** "Blocked to Ready for dev" into from and to ids. Labels may themselves contain " to ". */
function parseCell(cell: string, labels: Map<string, string>): string {
  const plain = cell.replace(/\s*\((pass|fail|redo|cancel|at merge)\)\s*$/, "");
  const known = [...labels.keys()].sort((a, b) => b.length - a.length);
  for (const from of known) {
    if (!plain.startsWith(`${from} to `)) continue;
    const rest = plain.slice(from.length + " to ".length);
    const to = labels.get(rest);
    if (to) return `${labels.get(from)}->${to}`;
  }
  throw new Error(`Cannot map spec row "${cell}" to contract states`);
}

interface FileMove {
  from: string;
  to: string;
  fallback_move?: boolean;
  runner_only?: boolean;
  trigger?: string;
  guards?: string[];
  evidence?: string[];
}

function fileTransitions(file: string): FileMove[] {
  const parsed = parse(readFileSync(join(MACHINE_2_DIR, file), "utf8")) as {
    transitions: FileMove[];
  };
  return parsed.transitions;
}

/** The moves of one contract file that the spec states as table rows. */
const fileMoves = (file: string): Set<string> =>
  new Set(
    fileTransitions(file)
      .filter((t) => t.fallback_move !== true)
      .map((t) => `${t.from}->${t.to}`),
  );

describe("contracts match the spec's transition tables (contract consistency, ADR 0105)", () => {
  it.each(PAIRS)("$file matches the $heading table", ({ file, heading }) => {
    const labels = labelMap();
    const specMoves = new Set(
      tableCells(heading).map((cell) => parseCell(cell, labels)),
    );
    const contractMoves = fileMoves(file);
    const specOnly = [...specMoves].filter((move) => !contractMoves.has(move));
    const contractOnly = [...contractMoves].filter((move) => !specMoves.has(move));
    expect(specOnly, `in the spec but not in ${file}`).toEqual([]);
    expect(contractOnly, `in ${file} but not in the spec table`).toEqual([]);
  });
});

describe("fallback moves are pinned to the spec's prose (contract consistency, ADR 0105)", () => {
  it("the files mark exactly the pinned fallback moves", () => {
    const marked = PAIRS.flatMap(({ file }) =>
      fileTransitions(file)
        .filter((t) => t.fallback_move === true)
        .map((t) => `${file}:${t.from}->${t.to}`),
    ).sort();
    expect(marked).toEqual(FALLBACK_MOVES.map((f) => `${f.file}:${f.move}`).sort());
  });

  it.each(FALLBACK_MOVES)(
    "$file $move comes from the $row row's fallback",
    ({ file, row, words }) => {
      const heading = PAIRS.find((pair) => pair.file === file)?.heading ?? "";
      const cells = tableRows(heading).find((r) => r[0] === row);
      expect(cells, `row ${row} under ${heading}`).toBeDefined();
      expect(cells?.at(-1)).toContain(words);
    },
  );
});

/** The merge guard (build plan M3.3, D-218): what every move on which the runner merges carries. */
const MERGE_GUARD = [
  "qa_verdict_independent_on_head",
  "docs_updated_or_none",
  "ci_green_on_head",
  "no_merge_conflict_on_head",
  "qa_rounds_below_cap",
  "privileged_paths_approved",
  "prod_env_protected",
];

/** What the design track's merge adds to the shared set (D-258, widened by D-550). */
const DESIGN_MERGE_EXTRA = ["option_folders_removed"];

describe("every merging move carries the merge guard (contract consistency, D-218)", () => {
  // A merging move is one whose spec row says the runner merges the PR.
  const merging = PAIRS.flatMap(({ file }) =>
    fileTransitions(file)
      .filter((t) => /The runner then merges the PR/.test(String(t.trigger)))
      .map((t) => ({ file, move: t })),
  );

  it("finds the merging move of both tracks", () => {
    expect(merging.map(({ file, move }) => `${file}:${move.from}->${move.to}`)).toEqual(
      [
        "code.yaml:in_qa_review->verifying_on_staging",
        "design.yaml:in_qa_review->verifying_on_staging",
      ],
    );
  });

  it.each(merging)("$file $move.from to $move.to has every check", ({ file, move }) => {
    // The design track's merge also checks that the PR carries no exploration option folder at
    // all (D-258, D-550). Only design items have exploration options, so the code track's merge
    // keeps the shared set.
    const expected =
      file === "design.yaml" ? [...MERGE_GUARD, ...DESIGN_MERGE_EXTRA] : MERGE_GUARD;
    expect([...(move.guards ?? [])].sort()).toEqual([...expected].sort());
    expect(move.evidence).toEqual(
      expect.arrayContaining(["merge_check", "merge_commit"]),
    );
  });

  it("the spec names the merge guard's checks in both merging rows", () => {
    for (const { heading } of PAIRS.slice(0, 2)) {
      const row = tableRows(heading).find(
        (r) => r[0] === "In QA review to Verifying on staging (pass)",
      );
      expect(row?.[1], heading).toMatch(/no merge conflict/);
      expect(row?.[1], heading).toMatch(/round cap/);
      expect(row?.[1], heading).toMatch(/privileged path/);
    }
    const design = tableRows("Design track").find(
      (r) => r[0] === "In QA review to Verifying on staging (pass)",
    );
    expect(design?.[1]).toMatch(/no exploration option folder at all/);
    expect(design?.[1]).toMatch(/screen lock passed/);
  });
});

describe("every track's dispatch out of its start state waits for blockers (contract consistency, D-268)", () => {
  // A design item Triage marks as blocked by another item waits for it like a code item, so the
  // dispatch moves of both tracks check blockers_done, and the spec's design row says so.
  it.each([
    { file: "code.yaml", move: "ready_for_dev->in_development" },
    {
      file: "design.yaml",
      move: "ready_for_design_exploration->in_design_exploration",
    },
  ])("$file $move checks blockers_done", ({ file, move }) => {
    const found = fileTransitions(file).find((t) => `${t.from}->${t.to}` === move);
    expect(found?.guards).toContain("blockers_done");
  });

  it("the spec's design dispatch row names the blockers", () => {
    const row = tableRows("Design track").find(
      (r) => r[0] === "Ready for design exploration to In design exploration",
    );
    expect(row?.[1]).toMatch(/every item blocking it is Done/);
  });
});

describe("runner-only moves are the ones a runner step owns (contract consistency, O-54)", () => {
  // The guards of the moves whose writes only their runner step makes: the Council's redo
  // (cancel, flag, counters, D-231), the escalation's way back (counters, O-46, D-227), the
  // cancel (its open requests cancelled, D-308), and the two ways from Verifying on staging into
  // Done, the staging check's and a cluster-target item's at merge (counters reset, D-307's
  // pattern, D-449, O-166).
  const RUNNER_GUARDS = [
    "council_redo_recorded",
    "council_decision_recorded",
    "didi_answer_recorded",
    "cancel_recorded",
    "staging_check_on_merge_commit",
    "merged_on_cluster_target",
  ];

  it("marks a move runner_only exactly when one of those guards guards it", () => {
    for (const { file } of PAIRS) {
      for (const t of fileTransitions(file)) {
        const owned = (t.guards ?? []).some((g) => RUNNER_GUARDS.includes(g));
        expect(t.runner_only === true, `${file}:${t.from}->${t.to}`).toBe(owned);
      }
    }
  });
});

/** The rows of the Machine 1 table in docs/spec.md section 3: state label and "Moves on when". */
function machineOneRows(): { label: string; owner: string; moves: string }[] {
  const spec = readFileSync("docs/spec.md", "utf8");
  const start = spec.indexOf("\n## 3. Machine 1");
  const end = spec.indexOf("\n## 4.", start);
  if (start < 0 || end < 0) throw new Error("docs/spec.md section 3 not found");
  return spec
    .slice(start, end)
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    )
    .filter(([first]) => first !== "State" && !/^-+$/.test(first ?? ""))
    .map(([label = "", owner = "", moves = ""]) => ({ label, owner, moves }));
}

describe("Machine 1's contract matches the spec's section 3 table (contract consistency, M3.6)", () => {
  const parsed = parse(readFileSync(join(MACHINE_1_DIR, "idea.yaml"), "utf8")) as {
    states: Record<string, { label: string; owner: string }>;
    transitions: FileMove[];
  };
  const byLabel = new Map(
    Object.entries(parsed.states).map(([id, state]) => [state.label, { id, ...state }]),
  );

  it("declares every state of the table, with the table's owner", () => {
    const rows = machineOneRows();
    // "Parked or Rejected" is one row for two states (D-124).
    const labels = rows.flatMap((r) =>
      r.label === "Parked or Rejected" ? ["Parked", "Rejected"] : [r.label],
    );
    expect([...byLabel.keys()].sort()).toEqual([...labels].sort());
    for (const row of rows) {
      for (const label of row.label === "Parked or Rejected"
        ? ["Parked", "Rejected"]
        : [row.label]) {
        expect(byLabel.get(label)?.owner, label).toBe(row.owner);
      }
    }
  });

  it('declares only moves the table states, as "Goes to" the next state', () => {
    const rows = new Map(machineOneRows().map((r) => [r.label, r.moves]));
    const labelOf = (id: string) => parsed.states[id]?.label ?? id;
    for (const move of parsed.transitions) {
      // A move out of an escalated state (escalation.yaml's, which the table has no row for) is
      // Didi dropping an idea with no work items (D-412), as the Parked or Rejected row says.
      if (!parsed.states[move.from]) {
        expect(move.from, `${move.from} to ${move.to}`).toMatch(/^escalated_to_/);
        expect(move.to).toBe("rejected");
        expect(rows.get("Parked or Rejected")).toContain(
          "Didi parks or drops the idea at any point",
        );
        continue;
      }
      expect(rows.get(labelOf(move.from)), `${move.from} to ${move.to}`).toContain(
        `Goes to ${labelOf(move.to)}`,
      );
    }
    expect(parsed.transitions.map((t) => `${t.from}->${t.to}`)).toEqual([
      "submitted->plan_accepted",
      "council_planning->plan_accepted",
      "submitted->plan_accepted",
      "council_planning->plan_accepted",
      "submitted->council_planning",
      "submitted->rejected",
      "plan_accepted->triage",
      "triage->handed_off",
      "council_planning->rejected",
      "plan_accepted->rejected",
      "triage->rejected",
      "handed_off->rejected",
      "submitted->rejected",
      "escalated_to_council->rejected",
      "escalated_to_didi->rejected",
    ]);
  });

  it("validates with Machine 2's escalated states, and keeps Submitted to Rejected as two runner-only ways (D-412, D-307)", () => {
    const { contracts, problems } = validateContracts(
      loadAllContractFiles("0".repeat(40)).raw,
      GUARD_NAMES,
    );
    expect(problems).toEqual([]);
    expect(
      contracts?.transitions
        .filter((t) => t.from === "submitted" && t.to === "rejected")
        .map((t) => [t.guards, t.runnerOnly, t.tracks, t.escalation]),
    ).toEqual([
      [["scanner_finding_gone"], true, undefined, undefined],
      [["cancel_recorded"], true, undefined, undefined],
    ]);
  });

  it("only the runner takes the planning chat's moves, on Didi's answer (D-266, D-230)", () => {
    const planning = parsed.transitions.filter((t) =>
      (t.guards ?? []).some((g) => g.startsWith("plan_") && g !== "plan_attached"),
    );
    expect(
      planning.map((t) => [`${t.from}->${t.to}`, t.guards, t.runner_only]),
    ).toEqual([
      ["submitted->plan_accepted", ["plan_approval_recorded"], true],
      ["council_planning->plan_accepted", ["plan_approval_recorded"], true],
      ["submitted->council_planning", ["plan_return_recorded"], true],
    ]);
  });

  it("the Council's own way into Plan accepted is runner only and guarded by its acceptance (D-307)", () => {
    const council = parsed.transitions.filter((t) =>
      (t.guards ?? []).includes("council_plan_accepted"),
    );
    expect(council.map((t) => [`${t.from}->${t.to}`, t.guards, t.runner_only])).toEqual(
      [
        ["submitted->plan_accepted", ["council_plan_accepted"], true],
        ["council_planning->plan_accepted", ["council_plan_accepted"], true],
      ],
    );
    const rows = new Map(machineOneRows().map((r) => [r.label, r.moves]));
    expect(rows.get("Submitted")).toMatch(/the Council accepts it itself/);
    expect(rows.get("Council planning")).toMatch(/the Council accepts it itself/);
  });

  it("only the runner rejects an idea: a scanner idea in Submitted no longer found (D-301), one further along after a cancel (D-308), or one Didi withdrew with no work items (D-412)", () => {
    const intoRejected = parsed.transitions.filter((t) => t.to === "rejected");
    expect(
      intoRejected.map((t) => [`${t.from}->${t.to}`, t.guards, t.runner_only]),
    ).toEqual([
      ["submitted->rejected", ["scanner_finding_gone"], true],
      ["council_planning->rejected", ["cancel_recorded"], true],
      ["plan_accepted->rejected", ["cancel_recorded"], true],
      ["triage->rejected", ["cancel_recorded"], true],
      ["handed_off->rejected", ["cancel_recorded"], true],
      ["submitted->rejected", ["cancel_recorded"], true],
      ["escalated_to_council->rejected", ["cancel_recorded"], true],
      ["escalated_to_didi->rejected", ["cancel_recorded"], true],
    ]);
    expect(intoRejected[0]?.trigger).toContain("scan:<scan id>");
    // Didi's withdrawal leaves every state an idea with no work items can be in, but Interview,
    // Needs Didi and Parked, which no move leads into (D-412).
    expect(
      intoRejected
        .filter((t) => String(t.trigger).includes("D-412"))
        .map((t) => t.from)
        .sort(),
    ).toEqual([
      "council_planning",
      "escalated_to_council",
      "escalated_to_didi",
      "plan_accepted",
      "submitted",
      "triage",
    ]);
    expect(
      parsed.transitions.filter((t) =>
        ["interview", "needs_didi", "parked"].includes(t.to),
      ),
    ).toEqual([]);
    expect(parsed.transitions.filter((t) => t.to === "parked")).toEqual([]);
    // No cancel leaves Interview or Needs Didi: an idea there has no work items yet.
    expect(
      parsed.transitions.filter((t) => ["interview", "needs_didi"].includes(t.from)),
    ).toEqual([]);
  });
});

describe("every work item state before its merge has one cancel move into Cancelled (contract consistency, D-308)", () => {
  const loaded = loadContractFiles("0".repeat(40));
  const { contracts } = validateContracts(loaded.raw, GUARD_NAMES);
  const TRACKS = ["design", "code", "infra", "docs"] as const;

  it.each(TRACKS)("the %s track", (track) => {
    const moves = contracts?.transitions ?? [];
    const onTrack = (m: { tracks?: readonly string[] }) =>
      !m.tracks || m.tracks.includes(track);
    // The states an item of the track can be in: those its moves leave or enter, but Done,
    // Cancelled and Verifying on staging (a merged item finishes normally, D-308 (6)).
    const states = new Set(
      moves
        .filter(onTrack)
        .flatMap((m) => [m.from, m.to])
        .filter(
          (s) =>
            !["any", "return", "done", "cancelled", "verifying_on_staging"].includes(s),
        ),
    );
    const cancels = moves.filter((m) => onTrack(m) && m.to === "cancelled");
    expect(cancels.map((m) => m.from).sort()).toEqual([...states].sort());
    for (const m of cancels) {
      expect(m.guards, `${m.from}`).toEqual(["cancel_recorded"]);
      expect(m.runnerOnly, `${m.from}`).toBe(true);
    }
    expect(moves.filter((m) => m.from === "cancelled")).toEqual([]);
    expect(cancels.some((m) => m.from === "verifying_on_staging")).toBe(false);
    expect(cancels.some((m) => m.from === "escalated_to_didi")).toBe(true);
  });
});

describe("a cluster-target item is Done at merge (contract consistency, D-449, O-166)", () => {
  it.each(PAIRS.slice(0, 2))(
    "$file has the spec's at-merge row as a runner-only move beside the staging check's",
    ({ file, heading }) => {
      const row = tableRows(heading).find(
        (r) => r[0] === "Verifying on staging to Done (at merge)",
      );
      expect(row?.[1], heading).toMatch(/Foreman's own cluster/);
      expect(row?.[3], heading).toMatch(/Platform apply/);
      const intoDone = fileTransitions(file).filter(
        (t) => t.from === "verifying_on_staging" && t.to === "done",
      );
      expect(intoDone.map((t) => [t.runner_only, (t.guards ?? [])[0]])).toEqual([
        [true, "staging_check_on_merge_commit"],
        [true, "merged_on_cluster_target"],
      ]);
      expect(intoDone[1]?.evidence).toEqual(["merge_commit"]);
    },
  );

  it("the spec says why, and the daily check's line, word for word", () => {
    const spec = readFileSync("docs/spec.md", "utf8");
    expect(spec).toContain("**Foreman's own items are Done at merge (D-449");
    expect(spec).toContain('"Foreman upgrade waiting for your Platform apply"');
  });
});

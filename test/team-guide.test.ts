// Seam: the repository's real contract files, as the app's Team page shows them (ADR 0137). It
// fails when the page would say something else than what the runs read and the state machines do.
import { describe, expect, it } from "vitest";

import {
  instructionsFor,
  readBotFiles,
  runLimits,
  type BotFiles,
} from "../src/adapters/contracts-file/bot-files.ts";
import { loadAllContractFiles } from "../src/adapters/contracts-file/load.ts";
import { readPersonas } from "../src/adapters/contracts-file/personas.ts";
import {
  readTaskTypeRuns,
  readTeamGuide,
  readTeamGuideFile,
} from "../src/adapters/contracts-file/team-guide.ts";
import type { AgentRole } from "../src/core/store.ts";
import { TEAM_MEMBERS } from "../src/core/team-guide.ts";

const file = readTeamGuideFile();
const guide = readTeamGuide();

interface State {
  owner: string;
}
const states = Object.assign(
  {},
  ...loadAllContractFiles("test").raw.files.map(
    ({ data }) => (data as { states: Record<string, State> }).states,
  ),
) as Record<string, State>;

/** Who the page names for each owner in the state machines. */
const MEMBER_OF_OWNER: Record<string, string> = {
  Council: "product",
  Triage: "product",
  Designer: "designer",
  Developer: "developer",
  QA: "quality",
  Operator: "you",
};
/** QA owns it, but plain code merges the work and checks staging, with no run of Quality. */
const DONE_BY_FOREMAN = "verifying_on_staging";

const roleOf = (taskType: string): AgentRole => taskType.split(":")[0] as AgentRole;

describe("the team guide (integration: ADR 0137)", () => {
  it("has an entry for every member of the team and no other", () => {
    expect(Object.keys(file.members).sort()).toEqual([...TEAM_MEMBERS].sort());
  });

  it("has one place for every state that someone owns, with that owner", () => {
    const owned = Object.keys(states).filter((id) => states[id]!.owner !== "Runner");
    const placed = [
      ...file.path.flatMap((step) => step.states),
      ...file.stuck.states,
      ...file.over,
    ];
    expect(placed.sort()).toEqual(owned.sort());
    for (const step of file.path)
      for (const id of step.states)
        expect([id, step.who]).toEqual([
          id,
          id === DONE_BY_FOREMAN ? "foreman" : MEMBER_OF_OWNER[states[id]!.owner],
        ]);
  });

  it("shows the instructions and limits that the runs get, word for word", () => {
    const bots: BotFiles = readBotFiles();
    const limits = runLimits(bots);
    const runs = readTaskTypeRuns(readPersonas());
    expect(Object.keys(runs).length).toBeGreaterThan(4);
    for (const [taskType, run] of Object.entries(runs)) {
      const role = roleOf(taskType);
      expect(run.instructions).toBe(instructionsFor(bots[role], taskType));
      expect(run.maxMinutes).toBe(limits[role].maxMinutes);
      expect(run.maxUsd).toBe(limits[role].maxUsd);
    }
  });

  it("gives every member something to read, and Didi's steps nothing to open", () => {
    for (const member of guide.members) {
      expect(member.does.length).toBeGreaterThan(0);
      expect(member.instructions.length).toBeGreaterThan(0);
      for (const { text } of member.instructions)
        expect(guide.texts[text]).toMatch(/\S/);
      if (member.id === "foreman") continue;
      expect(member.caresMostAbout.length).toBeGreaterThan(0);
      expect(member.never.length).toBeGreaterThan(0);
      expect(member.limits).not.toBeNull();
    }
    for (const step of guide.path)
      expect(step.handover === null).toBe(step.who === "you");
  });

  it("shows a persona's own lines, and only the rule of what it never does", () => {
    const { personas } = readPersonas();
    const designer = guide.members.find(({ id }) => id === "designer")!;
    expect(designer.caresMostAbout).toEqual(
      personas.designer.caresMostAbout.slice(0, 3),
    );
    expect(designer.never[0]).toBe("Design only the happy path");
    expect(designer.never).toContain("Invent facts, numbers, logos or quotes");
  });
});

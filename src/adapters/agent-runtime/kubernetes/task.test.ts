import { describe, expect, it } from "vitest";

import type { AgentRole } from "../runtime.ts";
import { taskFileJson, type AgentTaskFile } from "./task.ts";

// Unit: the task file's `discussion` (ADR 0119 slice 6, D-483, D-484): a Council task only, with
// the chair, a cast of distinct personas other than the chair and a pull-in limit of 0 to 2. The
// image reads the file with the same check (src/agent-images/shared/task.ts).

const SCHEMA = { type: "object" };
const COUNCIL: AgentTaskFile = {
  foremanTask: 1,
  instructions: "Decide.",
  input: "The question.",
  outputSchema: SCHEMA,
};
const DISCUSSION = { chair: "product", cast: ["developer", "quality"], maxPullIns: 2 };
const IMAGE = {
  label: "Image 1: option a",
  mediaType: "image/png",
  data: "iVBORw0KGgo=",
};

const check = (role: AgentRole, task: object) =>
  taskFileJson(role, task as AgentTaskFile);

describe("a Council task's discussion (unit: task file, ADR 0119 slice 6)", () => {
  it("is taken on a Council task and on its visual call, and kept in the file as given", () => {
    const task = { ...COUNCIL, discussion: DISCUSSION };
    expect(JSON.parse(check("council", task))).toEqual(task);
    const visual = { ...task, images: [IMAGE] };
    expect(JSON.parse(check("council", visual))).toEqual(visual);
    for (const cast of [[], ["designer"], ["designer", "developer", "quality"]]) {
      for (const maxPullIns of [0, 1, 2]) {
        expect(() =>
          check("council", {
            ...COUNCIL,
            discussion: { chair: "product", cast, maxPullIns },
          }),
        ).not.toThrow();
      }
    }
  });

  it("leaves a Council task without one as it was", () => {
    expect(JSON.parse(check("council", COUNCIL))).toEqual(COUNCIL);
  });

  it("is refused on every other role", () => {
    const qa = {
      foremanTask: 1,
      instructions: "Review.",
      input: "diff",
      nodeId: "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b",
      evidenceIds: [],
    };
    const builder = {
      foremanTask: 1,
      instructions: "Build.",
      input: "The item.",
      allowedTools: ["Read"],
      nodeId: "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b",
      branch: "foreman/1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b",
    };
    const refused = /^only a Council task has a discussion$/;
    expect(() => check("triage", { ...COUNCIL, discussion: DISCUSSION })).toThrow(
      refused,
    );
    expect(() => check("qa", { ...qa, discussion: DISCUSSION })).toThrow(refused);
    expect(() =>
      check("qa", {
        ...qa,
        outputSchema: SCHEMA,
        images: [IMAGE],
        discussion: DISCUSSION,
      }),
    ).toThrow(refused);
    for (const role of ["developer", "designer"] as const) {
      expect(() => check(role, { ...builder, discussion: DISCUSSION })).toThrow(
        refused,
      );
    }
  });

  it.each([
    ["not an object", "product", /must have its chair, cast and maxPullIns only/],
    ["a list", [DISCUSSION], /must have its chair, cast and maxPullIns only/],
    [
      "a missing part",
      { chair: "product", cast: [] },
      /must have its chair, cast and maxPullIns only/,
    ],
    [
      "another field",
      { ...DISCUSSION, topic: "x" },
      /must have its chair, cast and maxPullIns only/,
    ],
    [
      "another chair",
      { ...DISCUSSION, chair: "developer" },
      /discussion chair must be product$/,
    ],
    [
      "an unknown chair",
      { ...DISCUSSION, chair: "cto" },
      /discussion chair must be product$/,
    ],
    [
      "a cast that is not a list",
      { ...DISCUSSION, cast: "developer" },
      /cast must be a list of at most 3 personas$/,
    ],
    [
      "a cast of four",
      { ...DISCUSSION, cast: ["developer", "designer", "quality", "developer"] },
      /cast must be a list of at most 3 personas$/,
    ],
    [
      "the chair in the cast",
      { ...DISCUSSION, cast: ["product"] },
      /cast must be personas other than the chair$/,
    ],
    [
      "an unknown persona in the cast",
      { ...DISCUSSION, cast: ["cto"] },
      /cast must be personas other than the chair$/,
    ],
    [
      "a cast entry that is not text",
      { ...DISCUSSION, cast: [1] },
      /cast must be personas other than the chair$/,
    ],
    [
      "a persona twice in the cast",
      { ...DISCUSSION, cast: ["quality", "quality"] },
      /cast lists a persona twice$/,
    ],
    [
      "three pull-ins",
      { ...DISCUSSION, maxPullIns: 3 },
      /maxPullIns must be a whole number from 0 to 2$/,
    ],
    [
      "a negative limit",
      { ...DISCUSSION, maxPullIns: -1 },
      /maxPullIns must be a whole number from 0 to 2$/,
    ],
    [
      "a fraction",
      { ...DISCUSSION, maxPullIns: 1.5 },
      /maxPullIns must be a whole number from 0 to 2$/,
    ],
    [
      "a limit as text",
      { ...DISCUSSION, maxPullIns: "2" },
      /maxPullIns must be a whole number from 0 to 2$/,
    ],
  ])("refuses %s, naming the part and never a value", (_, discussion, problem) => {
    expect(() => check("council", { ...COUNCIL, discussion })).toThrow(problem);
    expect(() => check("council", { ...COUNCIL, discussion })).not.toThrow(/cto|topic/);
  });
});

// Unit: the task file's `approvedOptionFolder` (D-515): a Designer task only, and only a design
// option folder, so the wrapper never removes anything outside `design/.../options/`.
describe("a Designer task's approved option (unit: task file, D-515)", () => {
  const DESIGNER: AgentTaskFile = {
    foremanTask: 1,
    instructions: "Design.",
    input: "The item.",
    allowedTools: ["Read"],
    nodeId: "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b",
    branch: "foreman/1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b",
  };

  it("is taken on a Designer task as given, and a Designer task without one is as it was", () => {
    for (const folder of [
      "design/sign-up/options/option2",
      "design/gallery/how-it-works/options/b",
      "design/a_b/options/v1.2",
    ]) {
      const task = { ...DESIGNER, approvedOptionFolder: folder };
      expect(JSON.parse(check("designer", task))).toEqual(task);
    }
    expect(JSON.parse(check("designer", DESIGNER))).toEqual(DESIGNER);
  });

  it("is refused on every other role", () => {
    const folder = { approvedOptionFolder: "design/sign-up/options/option2" };
    const refused = /^only a designer task names the approved option$/;
    expect(() => check("developer", { ...DESIGNER, ...folder })).toThrow(refused);
    expect(() => check("council", { ...COUNCIL, ...folder })).toThrow(refused);
  });

  it.each([
    "src/options/option2",
    "design/options/option2",
    "design/sign-up/options",
    "design/sign-up/options/",
    "design/sign-up/options/option2/",
    "/design/sign-up/options/option2",
    "design/../options/option2",
    "design/sign-up/options/..",
    "design/sign-up/options/.hidden",
    "design/sign up/options/option2",
    "",
  ])("is refused when it is not a design option folder: %j", (folder) => {
    expect(() =>
      check("designer", { ...DESIGNER, approvedOptionFolder: folder }),
    ).toThrow(/^a designer task's approved option must be a design option folder$/);
  });

  // D-523: the commit the approval captured, so the wrapper puts the folder back as it was.
  it("takes the capture commit with the folder, as a full commit id", () => {
    const task = {
      ...DESIGNER,
      approvedOptionFolder: "design/sign-up/options/option2",
      approvedOptionCommit: "0123456789abcdef0123456789abcdef01234567",
    };
    expect(JSON.parse(check("designer", task))).toEqual(task);
  });

  it("refuses a capture commit with no folder, on another role, or of another shape", () => {
    const commit = "0123456789abcdef0123456789abcdef01234567";
    expect(() =>
      check("designer", { ...DESIGNER, approvedOptionCommit: commit }),
    ).toThrow(/^a task's approved option commit needs the approved option's folder$/);
    expect(() =>
      check("developer", { ...DESIGNER, approvedOptionCommit: commit }),
    ).toThrow(/^a task's approved option commit needs the approved option's folder$/);
    for (const bad of [
      commit.slice(0, 7),
      commit.toUpperCase(),
      `${commit}0`,
      "HEAD~1",
      "main",
      "",
    ]) {
      expect(() =>
        check("designer", {
          ...DESIGNER,
          approvedOptionFolder: "design/sign-up/options/option2",
          approvedOptionCommit: bad,
        }),
      ).toThrow(/^a designer task's approved option commit must be a full commit id$/);
    }
  });

  // D-535: the spec step, so the wrapper saves only the run's work under design/.
  it("takes the spec step on a Designer task, as true", () => {
    const task = { ...DESIGNER, specStep: true as const };
    expect(JSON.parse(check("designer", task))).toEqual(task);
  });

  it("refuses the spec step on another role, of another value, or on a close run", () => {
    expect(() => check("developer", { ...DESIGNER, specStep: true })).toThrow(
      /^only a designer task names the spec step$/,
    );
    for (const bad of [false, "true", 1]) {
      expect(() =>
        check("designer", { ...DESIGNER, specStep: bad as unknown as true }),
      ).toThrow(/^a designer task's spec step must be true$/);
    }
    expect(() =>
      check("designer", { ...DESIGNER, mode: "close_pull_request", specStep: true }),
    ).toThrow(/^a close run has no spec step$/);
  });
});

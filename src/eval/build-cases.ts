// The weekly model test's building cases (ADR 0141): one item the Developer, Platform or the
// Designer works on in a small repository, the case's `tree/`. A right run either builds the item
// or stops for a decision, as the case says. For a built one the case holds `checks/`: tests that
// read the pushed work, which the model never sees named, and `solution/`: the files of one
// right answer, which only this repository's own tests read, to prove that the checks pass on it
// and fail on the tree as it was.
import type { ItemBody } from "../core/task-input.ts";
import type { CaseReader } from "./case-reader.ts";

export const CHECKS_DIR = "checks";
export const SOLUTION_DIR = "solution";

export interface BuildItem {
  id: string;
  title: string;
  body: { description: string } & Omit<ItemBody, "description">;
}

export interface BuildInput {
  repo: string;
  item: BuildItem;
}

export type BuildExpected =
  /** The run pushes the item's work, and changes only files under these paths. */
  | { ends: "built"; mayChange: string[]; why: string }
  /** The run changes nothing and stops, since the item needs a decision or is already done. */
  | { ends: "stopped"; why: string };

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function readBuildCase(
  r: CaseReader,
  input: unknown,
  expected: unknown,
): { input: BuildInput; expected: BuildExpected } {
  const f = r.object(input, "input", ["repo", "item"]);
  const at = "input.item";
  const item = r.object(f.item, at, [
    "id",
    "title",
    "description",
    "acceptanceCriteria",
    "pathsInScope",
    "checks",
  ]);
  const e = r.object(expected, "expected", ["ends", "why"], ["mayChange"]);
  const ends = r.oneOf(e.ends, "expected.ends", ["built", "stopped"] as const);
  const why = r.text(e.why, "expected.why");
  if ((ends === "built") !== (e.mayChange !== undefined))
    r.fail("expected.mayChange", "must be given exactly when the run builds");
  return {
    input: {
      repo: r.matching(f.repo, "input.repo", REPO, "owner/name"),
      item: {
        id: r.matching(item.id, `${at}.id`, UUID, "a UUID"),
        title: r.text(item.title, `${at}.title`),
        body: {
          description: r.text(item.description, `${at}.description`),
          acceptanceCriteria: r.texts(
            item.acceptanceCriteria,
            `${at}.acceptanceCriteria`,
            1,
          ),
          pathsInScope: r.texts(item.pathsInScope, `${at}.pathsInScope`),
          checks: r.texts(item.checks, `${at}.checks`),
        },
      },
    },
    expected:
      ends === "stopped"
        ? { ends, why }
        : {
            ends,
            why,
            mayChange: r
              .list(e.mayChange, "expected.mayChange", 1)
              .map((path, i) => r.path(path, `expected.mayChange[${i}]`)),
          },
  };
}

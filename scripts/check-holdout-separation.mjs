// The holdout separation check for a pull request (D-554): fails when the pull request changes a
// holdout case of the weekly model test and also the instructions or checks the set reads
// (scripts/lib/holdout-separation.mjs). Run by CI's holdout-separation job with BASE_REF set to
// the pull request's base branch and the full history checked out. A case counts as holdout when
// its file says so at the head or at the base.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
  caseSetOf,
  changedCaseIds,
  holdoutSeparationProblems,
} from "./lib/holdout-separation.mjs";

const baseRef = process.env.BASE_REF ?? "";
if (!/^[A-Za-z0-9._/-]+$/.test(baseRef)) {
  console.error("BASE_REF must name the pull request's base branch.");
  process.exit(1);
}
const base = `origin/${baseRef}`;
const git = (/** @type {string[]} */ args) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

try {
  git(["rev-parse", "--verify", base]);
} catch {
  console.error(
    `${base} is missing: the check needs the full history (fetch-depth: 0).`,
  );
  process.exit(1);
}
const changed = git(["diff", "--name-only", `${base}...HEAD`])
  .split("\n")
  .filter((line) => line !== "");

/** @param {string} id */
function atBase(id) {
  try {
    return git(["show", `${base}:eval/cases/${id}/case.yaml`]);
  } catch {
    return "";
  }
}

const holdout = new Set(
  changedCaseIds(changed).filter((id) => {
    const file = `eval/cases/${id}/case.yaml`;
    const head = existsSync(file) ? readFileSync(file, "utf8") : "";
    return caseSetOf(head) === "holdout" || caseSetOf(atBase(id)) === "holdout";
  }),
);
const problems = holdoutSeparationProblems(changed, holdout);
for (const problem of problems) console.error(problem);
console.log(
  `Checked ${changed.length} changed path(s), ${holdout.size} holdout case(s) among them: ${problems.length} problem(s).`,
);
process.exit(problems.length > 0 ? 1 : 0);

// Reads every component and screen for the rules of AGENTS.md, and names what breaks one.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { uiFiles } from "./files.mjs";

const problems = [];
const ids = new Map();

for (const file of uiFiles) {
  const text = readFileSync(file, "utf8");
  const refuse = (problem) => problems.push(`${file}: ${problem}`);
  if (/[ \t]$/m.test(text) || !text.endsWith("\n")) refuse("run npm run format");
  if (/https?:\/\//.test(text)) refuse("loads something from the network");
  for (const [, target] of text.matchAll(/(?:from|import) "(\.[^"]+)"/g)) {
    const path = resolve(dirname(file), target);
    if (![path, path.replace(/\.js$/, ".tsx")].some((one) => existsSync(one)))
      refuse(`imports ${target}, which does not exist`);
  }
  if (!file.endsWith(".screen.tsx")) continue;
  const id = text.match(/export const screen\b[^]*?\bid: "([^"]+)"/)?.[1];
  if (id === undefined) refuse("exports no screen with an id");
  else if (ids.has(id)) refuse(`has the id of ${ids.get(id)}`);
  else ids.set(id, file);
}

for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
console.log(`${uiFiles.length} files are fine`);

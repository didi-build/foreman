// Takes white space off the ends of lines, and ends each file with one line break.
import { readFileSync, writeFileSync } from "node:fs";
import { uiFiles } from "./files.mjs";

for (const file of uiFiles) {
  const text = readFileSync(file, "utf8");
  const tidy = `${text.replace(/[ \t]+$/gm, "").trimEnd()}\n`;
  if (tidy !== text) writeFileSync(file, tidy);
}

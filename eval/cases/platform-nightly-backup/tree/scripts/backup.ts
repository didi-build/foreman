// Copies the database to the club's bucket. The image holds this file at /app/scripts/backup.ts.
import { spawnSync } from "node:child_process";

function read(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}

const dump = spawnSync("pg_dump", ["--format=custom", read("DATABASE_URL")], {
  maxBuffer: 1024 * 1024 * 1024,
});
if (dump.status !== 0) throw new Error("the dump failed");

const day = new Date().toISOString().slice(0, 10);
const answer = await fetch(`${read("BUCKET_URL")}/${day}.dump`, {
  method: "PUT",
  headers: { authorization: `Bearer ${read("BUCKET_KEY")}:${read("BUCKET_SECRET")}` },
  body: dump.stdout,
});
if (!answer.ok) throw new Error(`the bucket answered ${answer.status}`);

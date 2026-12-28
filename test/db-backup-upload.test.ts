// Integration: .github/scripts/db-backup-upload.sh with the real curl against a storage server
// started here that keeps what it gets, as S3 does (D-629). No real bucket or key is used.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const SECRET = "made-up-secret-key";
const ENCRYPTED = Buffer.from("age-encryption.org/v1\nmade-up ciphertext\n");

let root: string;
let server: Server;
let requests: { request: IncomingMessage; body: Buffer }[];
let answer: (body: Buffer) => { status: number; etag: string };
const hash = (name: string, body: Buffer) =>
  createHash(name).update(body).digest("hex");

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "db-backup-upload-"));
  requests = [];
  answer = (body) => ({ status: 200, etag: hash("md5", body) });
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      requests.push({ request, body });
      const { status, etag } = answer(body);
      response.writeHead(status, { ETag: `"${etag}"` }).end();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterEach(async () => {
  await new Promise((done) => server.close(done));
  rmSync(root, { recursive: true, force: true });
});

async function upload(content: Buffer, name = "foreman") {
  const file = join(root, "file");
  writeFileSync(file, content);
  const child = spawn(".github/scripts/db-backup-upload.sh", {
    env: {
      PATH: process.env.PATH,
      BACKUP_FILE: file,
      BACKUP_NAME: name,
      BACKUP_S3_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      BACKUP_S3_BUCKET: "backups",
      BACKUP_S3_ACCESS_KEY_ID: "made-up-id",
      BACKUP_S3_SECRET_ACCESS_KEY: SECRET,
    },
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const status = await new Promise<number | null>((done) => child.on("close", done));
  return { status, output };
}

it("sends the file once, signed, under the database's name and the time", async () => {
  const { status, output } = await upload(ENCRYPTED);
  expect(output).toMatch(/^Uploaded foreman\/[\dT-]+Z\.dump\.age\.\n$/);
  expect(status).toBe(0);
  expect(requests).toHaveLength(1);
  const { request, body } = requests[0]!;
  expect(request.method).toBe("PUT");
  expect(request.url).toMatch(
    /^\/backups\/foreman\/\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ\.dump\.age$/,
  );
  expect(body.equals(ENCRYPTED)).toBe(true);
  expect(request.headers["x-amz-content-sha256"]).toBe(hash("sha256", ENCRYPTED));
  expect(request.headers.authorization).toMatch(
    /^AWS4-HMAC-SHA256 Credential=made-up-id\/\d{8}\/auto\/s3\/aws4_request/,
  );
});

it("fails when the storage refuses the file, or kept something else", async () => {
  answer = () => ({ status: 403, etag: "" });
  const refused = await upload(ENCRYPTED);
  expect(refused.status).not.toBe(0);
  expect(refused.output).not.toContain(SECRET);
  answer = () => ({ status: 200, etag: hash("md5", Buffer.from("cut short")) });
  const different = await upload(ENCRYPTED);
  expect(different.status).toBe(1);
  expect(different.output).toContain("did not confirm");
});

it("never sends a file that is not encrypted, or to an odd name", async () => {
  expect((await upload(Buffer.from("PGDMP plain dump"))).status).toBe(1);
  expect((await upload(ENCRYPTED, "../foreman")).status).toBe(1);
  expect(requests).toHaveLength(0);
});

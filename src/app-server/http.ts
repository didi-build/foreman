// What the app service's routes share for reading a request and writing an answer (ADR 0126).
import type { IncomingMessage, ServerResponse } from "node:http";

export type Route = (
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void>;

/** Room for the longest message, in which a character can take four bytes. */
const MAX_BODY_BYTES = 40_000;

export function cookieOf(request: IncomingMessage, name: string): string | undefined {
  for (const pair of (request.headers.cookie ?? "").split(";")) {
    const at = pair.indexOf("=");
    if (at !== -1 && pair.slice(0, at).trim() === name)
      return pair.slice(at + 1).trim();
  }
  return undefined;
}

export const setCookie = (name: string, value: string, seconds: number): string =>
  `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;

/** The body's fields, or none when it is too long or not a JSON object. */
export async function readFields(
  request: IncomingMessage,
): Promise<Record<string, unknown>> {
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    bytes += part.length;
    if (bytes > MAX_BODY_BYTES) return {};
    parts.push(part);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(parts).toString("utf8"));
    return value !== null && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function redirect(response: ServerResponse, location: string): void {
  response.writeHead(302, { location });
  response.end();
}

export function sendText(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  response.end(text);
}

export function sendNothing(response: ServerResponse): void {
  response.writeHead(204);
  response.end();
}

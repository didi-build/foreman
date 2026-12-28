// Reading the proxy's own fixed lines back from its log (./served-tiers.ts, ./served-use.ts).

/** The service name the proxy's logger writes on every line (./main.ts). */
const SERVICE = "egress-proxy";

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * The newest line with this message, or null. A line counts by its message; the newest one must
 * carry the proxy's service and level and the run's id, or the answer is null, never an older
 * line. Lines that are not JSON are skipped, so a cut first line of a log tail does no harm.
 */
export function newestLine(
  log: string | null,
  message: string,
  runId: string,
): Record<string, unknown> | null {
  if (!log) return null;
  const lines = log.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = (lines[i] as string).trim();
    if (!line.startsWith("{")) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(value) || value.message !== message) continue;
    const ours =
      value.service === SERVICE && value.level === "info" && value.runId === runId;
    return ours ? value : null;
  }
  return null;
}

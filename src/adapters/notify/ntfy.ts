// The push alert port over ntfy (ADR 0124, D-570): one HTTP POST to `<server>/<topic>` with the
// alert's text as the body and its title, priority and link as ntfy's headers
// (https://docs.ntfy.sh/publish/). Didi subscribes to the topic in ntfy's phone app.
//
// The topic is the only thing that keeps the alerts to Didi on the public server, so it is a
// secret: read by path through the secret interface (`platform/notify/ntfy-topic`, ADR 0111
// section 4) on each send, checked to be long and random-looking, and never logged, returned or
// put in an error. A refused send throws with a fixed sentence and ntfy's status only. The
// caller (src/core/alerts.ts) marks nothing when a send throws, so the next pass tries again.
import type { Alert, Notifier } from "../../core/alerts.ts";

/** ntfy's public server; a self-hosted one can replace it later (ADR 0124). */
export const NTFY_SERVER = "https://ntfy.sh";

/**
 * A topic long enough that nobody guesses it: 32 to 64 letters, digits, `-` or `_`. ntfy allows
 * up to 64 such characters.
 */
const TOPIC = /^[A-Za-z0-9_-]{32,64}$/;

/** Each send gives up after this long, so a slow ntfy never holds the reconcile pass. */
export const NTFY_TIMEOUT_MS = 10_000;

/** A send ntfy did not accept. Names the step and status only, never the topic. */
export class NtfyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NtfyError";
  }
}

export interface NtfyOptions {
  /** The topic, read from the secret store on each send. */
  topic: () => Promise<string>;
  server?: string;
  fetch?: typeof fetch;
}

export function createNtfyNotifier(options: NtfyOptions): Notifier {
  const server = options.server ?? NTFY_SERVER;
  const send = options.fetch ?? fetch;
  return {
    async send(alert: Alert): Promise<void> {
      let topic: string;
      try {
        topic = (await options.topic()).trim();
      } catch {
        throw new NtfyError("the ntfy topic could not be read");
      }
      if (!TOPIC.test(topic)) {
        throw new NtfyError("the ntfy topic must be 32 to 64 letters, digits, - or _");
      }
      const headers: Record<string, string> = {
        Title: alert.title,
        Priority: alert.priority,
        Tags: "bell",
        "Content-Type": "text/plain; charset=utf-8",
      };
      if (alert.click) headers.Click = alert.click;
      let response: Response;
      try {
        response = await send(`${server}/${topic}`, {
          method: "POST",
          headers,
          body: alert.message,
          signal: AbortSignal.timeout(NTFY_TIMEOUT_MS),
        });
      } catch {
        throw new NtfyError("ntfy could not be reached");
      }
      if (!response.ok) throw new NtfyError(`ntfy answered ${response.status}`);
    },
  };
}

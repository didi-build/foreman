// Seam: unit, the ntfy adapter with a fake fetch and made-up topics (ADR 0124): the request it
// makes, and that no refusal names the topic.
import { describe, expect, it } from "vitest";

import { createNtfyNotifier, NtfyError } from "./ntfy.ts";

const TOPIC = "a".repeat(20) + "B7_-" + "c".repeat(16);
const ALERT = {
  title: "Foreman needs your answer",
  message: "1 new question blocks work.\n- escalation r1",
  click:
    "https://windmill.example/flows/get/f/foreman/answer_request?workspace=foreman",
  priority: "high" as const,
};

function fake(status = 200) {
  const asked: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    return new Response("{}", { status });
  }) as unknown as typeof globalThis.fetch;
  return { asked, fetch };
}

describe("the ntfy notifier (unit, ADR 0124)", () => {
  it("posts the message to the topic with the title, priority and link as headers", async () => {
    const f = fake();
    await createNtfyNotifier({ topic: async () => ` ${TOPIC}\n`, fetch: f.fetch }).send(
      ALERT,
    );
    expect(f.asked).toHaveLength(1);
    const [{ url, init }] = f.asked as [(typeof f.asked)[number]];
    expect(url).toBe(`https://ntfy.sh/${TOPIC}`);
    expect(init.method).toBe("POST");
    expect(init.body).toBe(ALERT.message);
    expect(init.headers).toMatchObject({
      Title: ALERT.title,
      Priority: "high",
      Click: ALERT.click,
    });
  });

  it("sends no Click header when the alert has no link", async () => {
    const f = fake();
    await createNtfyNotifier({ topic: async () => TOPIC, fetch: f.fetch }).send({
      ...ALERT,
      click: null,
    });
    expect(f.asked[0]?.init.headers).not.toHaveProperty("Click");
  });

  it("refuses a short or odd topic before any request, naming no topic", async () => {
    for (const topic of [
      "short",
      `${TOPIC}/x`,
      "a".repeat(65),
      "with space".repeat(4),
    ]) {
      const f = fake();
      const send = createNtfyNotifier({
        topic: async () => topic,
        fetch: f.fetch,
      }).send(ALERT);
      await expect(send).rejects.toThrow(NtfyError);
      await expect(send).rejects.not.toThrow(topic);
      expect(f.asked).toEqual([]);
    }
  });

  it("names only the step and status when ntfy refuses or cannot be reached", async () => {
    await expect(
      createNtfyNotifier({ topic: async () => TOPIC, fetch: fake(429).fetch }).send(
        ALERT,
      ),
    ).rejects.toThrow(/^ntfy answered 429$/);
    const down = (async () => {
      throw new Error(`connect failed to ntfy.sh/${TOPIC}`);
    }) as unknown as typeof fetch;
    const unreachable = createNtfyNotifier({
      topic: async () => TOPIC,
      fetch: down,
    }).send(ALERT);
    await expect(unreachable).rejects.toThrow(/^ntfy could not be reached$/);
    const unread = createNtfyNotifier({
      topic: async () => {
        throw new Error(
          "the secret variable at f/foreman/platform/notify/ntfy-topic: 404",
        );
      },
      fetch: fake().fetch,
    }).send(ALERT);
    await expect(unread).rejects.toThrow(/^the ntfy topic could not be read$/);
  });
});

import { expect, test, type APIRequestContext } from "@playwright/test";

// The routes that took over from Server Actions. Every request here is refused, so no vote or event is written.

/** A made-up visitor address per call site and run, so request budgets never carry over between tests or runs. */
const visitor = (name: string) => `e2e-${name}-${Date.now()}`;

/** A Buffer goes out as it is: Playwright would quote a string that isn't JSON into one that is. */
function post(request: APIRequestContext, path: string, data: unknown, from: string, contentType = "application/json") {
  return request.post(path, { data, headers: { "content-type": contentType, "x-forwarded-for": from } });
}

const selfVote = { targetCardId: 1, replacementCardId: 1, value: 1 };

test("rejects invalid votes", async ({ request }) => {
  const malformed = await post(request, "/api/votes", Buffer.from("{"), visitor("vote-malformed"));
  expect(malformed.status()).toBe(400);
  expect((await malformed.json()).error.code).toBe("VALIDATION");

  const self = await post(request, "/api/votes", selfVote, visitor("vote-self"));
  expect(self.status()).toBe(400);
  expect((await self.json()).error.code).toBe("VALIDATION");
});

test("rejects invalid rec events", async ({ request }) => {
  const malformed = await post(request, "/api/rec-events", Buffer.from("{"), visitor("event-malformed"));
  expect(malformed.status()).toBe(400);

  const invalid = await post(request, "/api/rec-events", { kind: "shown", mode: "add" }, visitor("event"));
  expect(invalid.status()).toBe(400);
  expect((await invalid.json()).error.code).toBe("VALIDATION");

  const empty = await post(request, "/api/rec-events", { events: [] }, visitor("events"));
  expect(empty.status()).toBe(400);
  expect((await empty.json()).error.message).toBe("Send at least one event.");
});

test("rejects invalid deck coverage requests", async ({ request }) => {
  const noDeck = await post(request, "/api/deck-coverage", {}, visitor("coverage"));
  expect(noDeck.status()).toBe(400);
  expect((await noDeck.json()).error.code).toBe("VALIDATION");

  const deck = { commanders: [1], cards: [{ cardId: 2, quantity: 1, section: "main" }] };
  const account = await post(request, "/api/deck-coverage", { deck, ownership: { kind: "account" } }, visitor("coverage-account"));
  expect(account.status()).toBe(401);
  expect((await account.json()).error.code).toBe("UNAUTHENTICATED");
});

test("refuses the writes another site's page can send", async ({ request }) => {
  for (const path of ["/api/votes", "/api/rec-events", "/api/deck-coverage"]) {
    // A form or a no-preflight fetch can't say JSON. The bodies are invalid anyway, so nothing is written either way.
    const plain = await post(request, path, Buffer.from(JSON.stringify(selfVote)), visitor("plain"), "text/plain");
    expect(plain.status()).toBe(400);
    expect((await plain.json()).error.message).toBe("Send this request as JSON.");

    // Saying JSON needs a preflight, which is never granted.
    const preflight = await request.fetch(path, {
      method: "OPTIONS",
      headers: {
        origin: "https://elsewhere.example",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(preflight.headers()["access-control-allow-origin"]).toBeUndefined();
  }
});

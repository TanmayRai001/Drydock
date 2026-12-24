/** The Fix PR dialog must say what went wrong, not one message for every refusal. */
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { FixApiError, openFixPr, PR_MESSAGES } from "../../src/components/fix/api";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function messageFor(status: number, body: unknown): Promise<string> {
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status });
  try {
    await openFixPr({ repo: "https://github.com/a/b", patches: [], token: "t" });
  } catch (e) {
    assert.ok(e instanceof FixApiError);
    return e.message;
  }
  throw new Error("expected a failure");
}

it("shows the server's reason", async () => {
  const reason = "The token can push code but can't open pull requests.";
  assert.equal(await messageFor(403, { code: "forbidden", message: reason }), reason);
});

it("falls back to a general message when there is no usable reason", async () => {
  for (const message of [undefined, "", 5, "x".repeat(601)]) {
    assert.equal(await messageFor(403, { code: "forbidden", message }), PR_MESSAGES.forbidden);
  }
});

it("keeps the waiting time for rate limits", async () => {
  assert.match(await messageFor(429, { code: "rate_limited", message: "slow down", retryAfter: 60 }), /60 seconds/);
});

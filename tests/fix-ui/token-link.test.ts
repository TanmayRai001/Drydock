import assert from "node:assert/strict";
import { test } from "node:test";
import { newTokenUrl, repoSlug } from "../../src/components/fix/lib";

test("the token link asks only for what a Fix PR needs, for a short time", () => {
  const url = new URL(newTokenUrl("https://github.com/acme-inc/shop.js"));
  assert.equal(url.origin + url.pathname, "https://github.com/settings/personal-access-tokens/new");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    name: "Drydock fix",
    description: "Open one Drydock fix pull request",
    expires_in: "7",
    contents: "write",
    pull_requests: "write",
    target_name: "acme-inc",
  });
});

test("repoSlug accepts GitHub repository URLs only", () => {
  assert.deepEqual(repoSlug("https://github.com/o/r.git"), { owner: "o", name: "r" });
  assert.equal(repoSlug("https://example.com/o/r"), null);
  assert.equal(new URL(newTokenUrl("my folder")).searchParams.get("target_name"), null);
});

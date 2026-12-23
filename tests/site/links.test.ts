import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { repoUrlFrom } from "../../src/components/site/links";

describe("repoUrlFrom (NEXT_PUBLIC_DRYDOCK_REPO_URL)", () => {
  it("accepts a GitHub repository URL and returns the canonical form", () => {
    assert.equal(repoUrlFrom("https://github.com/acme/drydock"), "https://github.com/acme/drydock");
    assert.equal(repoUrlFrom(" https://github.com/acme/drydock/ "), "https://github.com/acme/drydock");
    assert.equal(repoUrlFrom("https://github.com/acme/drydock.git"), "https://github.com/acme/drydock");
  });

  it("treats anything else as unset", () => {
    for (const bad of [
      undefined,
      "",
      "https://github.com/",
      "https://github.com/acme",
      "http://github.com/acme/drydock",
      "https://gitlab.com/acme/drydock",
      "https://github.com.evil.example/acme/drydock",
      "https://user@github.com/acme/drydock",
      "https://github.com/acme/drydock/blob/main/README.md",
      "javascript:alert(1)",
      "git@github.com:acme/drydock.git",
    ]) {
      assert.equal(repoUrlFrom(bad), null, String(bad));
    }
  });
});

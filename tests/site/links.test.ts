import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { repoUrlFrom } from "../../src/components/site/links";

describe("repoUrlFrom (NEXT_PUBLIC_SHIPCHECK_REPO_URL)", () => {
  it("accepts a GitHub repository URL and returns the canonical form", () => {
    assert.equal(repoUrlFrom("https://github.com/acme/shipcheck"), "https://github.com/acme/shipcheck");
    assert.equal(repoUrlFrom(" https://github.com/acme/shipcheck/ "), "https://github.com/acme/shipcheck");
    assert.equal(repoUrlFrom("https://github.com/acme/shipcheck.git"), "https://github.com/acme/shipcheck");
  });

  it("treats anything else as unset", () => {
    for (const bad of [
      undefined,
      "",
      "https://github.com/",
      "https://github.com/acme",
      "http://github.com/acme/shipcheck",
      "https://gitlab.com/acme/shipcheck",
      "https://github.com.evil.example/acme/shipcheck",
      "https://user@github.com/acme/shipcheck",
      "https://github.com/acme/shipcheck/blob/main/README.md",
      "javascript:alert(1)",
      "git@github.com:acme/shipcheck.git",
    ]) {
      assert.equal(repoUrlFrom(bad), null, String(bad));
    }
  });
});

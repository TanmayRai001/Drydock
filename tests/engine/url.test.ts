import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { acquireTarget, parseGitHubUrl, DrydockError } from "../../src/engine/fetch";

describe("parseGitHubUrl", () => {
  it("accepts plain repo URLs and normalises suffixes", () => {
    const cases: [string, string, string][] = [
      ["https://github.com/OWASP/NodeGoat", "OWASP", "NodeGoat"],
      ["https://github.com/OWASP/NodeGoat/", "OWASP", "NodeGoat"],
      ["https://github.com/OWASP/NodeGoat.git", "OWASP", "NodeGoat"],
      ["  https://github.com/vercel/next.js  ", "vercel", "next.js"],
      ["https://github.com/a-b/c_d.e", "a-b", "c_d.e"],
      ["https://github.com/owner/repo/tree/main", "owner", "repo"],
      ["https://github.com/owner/repo/tree/feature/x-1", "owner", "repo"],
      ["HTTPS://GitHub.com/owner/repo", "owner", "repo"],
    ];
    for (const [input, owner, repo] of cases) {
      const r = parseGitHubUrl(input);
      assert.ok(r.ok, `expected ok for ${input}: ${!r.ok ? r.message : ""}`);
      if (r.ok) {
        assert.equal(r.owner, owner);
        assert.equal(r.repo, repo);
        assert.equal(r.cloneUrl, `https://github.com/${owner}/${repo}.git`);
        assert.equal(r.webUrl, `https://github.com/${owner}/${repo}`);
      }
    }
  });

  it("rejects hostile and malformed inputs with a friendly message", () => {
    const bad = [
      "https://github.com/a/b?x",
      "https://github.com/a/b#readme",
      "https://user:pw@github.com/a/b",
      "https://token@github.com/a/b",
      "http://github.com/a/b",
      "git@github.com:a/b.git",
      "ssh://git@github.com/a/b",
      "https://github.com.evil.com/a/b",
      "https://evil.com/github.com/a/b",
      "https://github.com:443/a/b",
      "https://gist.github.com/a/b",
      "../",
      "../../etc/passwd",
      "/etc",
      "file:///etc/passwd",
      "https://github.com/a",
      "https://github.com/a/..",
      "https://github.com/a/.",
      "https://github.com/../b",
      "https://github.com/a/b/blob/main/x.js",
      "https://github.com/a/b/tree/../../x",
      "https://github.com/a%2Fb/c",
      "https://github.com\\a\\b",
      "https://github.com/a b/c",
      "https://github.com/a/\tb",
      "https://github.com/a/b\u0000",
      "https://github.com/-a/b",
      "https://github.com/a--b/c",
      "https://github.com/" + "a".repeat(40) + "/b",
      "https://github.com/a/" + "b".repeat(101),
      "https://github.com/a/.git",
      "",
      "github.com/a/b",
    ];
    for (const input of bad) {
      const r = parseGitHubUrl(input);
      assert.equal(r.ok, false, `expected rejection for ${JSON.stringify(input)}`);
      if (!r.ok) assert.ok(r.message.length > 10);
    }
  });
});

describe("acquireTarget", () => {
  it("rejects local paths unless local mode is enabled", async () => {
    const prev = process.env.DRYDOCK_ALLOW_LOCAL;
    delete process.env.DRYDOCK_ALLOW_LOCAL;
    try {
      await assert.rejects(acquireTarget("/tmp"), (e: unknown) => e instanceof DrydockError && e.code === "local-not-allowed");
      await assert.rejects(acquireTarget("file:///tmp"), (e: unknown) => e instanceof DrydockError && e.code === "invalid-target");
    } finally {
      if (prev !== undefined) process.env.DRYDOCK_ALLOW_LOCAL = prev;
    }
  });

  it("scans an existing absolute directory in place when allowed, with a no-op cleanup", async () => {
    const dir = path.resolve(tmpdir());
    const t = await acquireTarget(dir, { allowLocal: true });
    assert.equal(t.isLocal, true);
    assert.equal(t.dir, dir);
    await t.cleanup();
    await assert.rejects(acquireTarget("relative/path", { allowLocal: true }));
    await assert.rejects(acquireTarget("/definitely/not/here", { allowLocal: true }), (e: unknown) => e instanceof DrydockError);
  });

  it("rejects invalid URLs before any network access", async () => {
    await assert.rejects(acquireTarget("https://user:pw@github.com/a/b"), (e: unknown) => e instanceof DrydockError && e.code === "invalid-target");
  });
});

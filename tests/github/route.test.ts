/**
 * The real route module, with the global fetch replaced by the fake GitHub API.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { POST } from "../../src/app/api/fix-pr/route";
import { fakeGitHub, HEAD, jsonRequest, makePatch, requestBody } from "./helpers";

describe("POST /api/fix-pr (route module)", () => {
  it("opens a pull request through the global fetch, only on api.github.com", async () => {
    // Real code: the route re-checks the patched file on the server before writing anything.
    const db = ['import { Pool } from "pg";', "const pool = new Pool();", "export async function find(req) {", "  return pool.query(`SELECT * FROM users WHERE id = ${req.query.id}`);", "}", ""].join("\n");
    const gh = fakeGitHub({ files: { "src/db.ts": db } });
    const patch = makePatch({
      startLine: 4,
      before: "  return pool.query(`SELECT * FROM users WHERE id = ${req.query.id}`);",
      after: '  return pool.query("SELECT * FROM users WHERE id = $1", [req.query.id]);',
    });
    const saved = globalThis.fetch;
    globalThis.fetch = ((input: string, init: RequestInit) => gh.fetch(String(input), init)) as typeof fetch;
    try {
      const res = await POST(jsonRequest(requestBody({ patches: [patch] })));
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(body.number, 42);
      assert.match(body.branch, new RegExp(`^shipcheck/fix-${HEAD.slice(0, 7)}-\\d{14}$`));
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.ok(gh.calls.every((c) => new URL(c.url).origin === "https://api.github.com"));
    } finally {
      globalThis.fetch = saved;
    }
  });

  it("answers errors as JSON with a code and message", async () => {
    const res = await POST(jsonRequest({ repo: "https://github.com/acme/app" }));
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
    const body = await res.json();
    assert.equal(body.code, "bad_request");
    assert.equal(typeof body.message, "string");
  });
});

/**
 * Fix PR end to end against a fake GitHub API: request sequence and payloads, conflicts,
 * permissions, validation, error mapping, cleanup, timeouts and rate limits.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFixPrHandler } from "../../src/server/github/handler";
import { fakeGitHub, HEAD, jsonRequest, makePatch, requestBody, TOKEN, TREE, type FakeOptions } from "./helpers";

const NOW = new Date(Date.UTC(2026, 11, 12, 10, 15, 30));
const ZWJ = String.fromCharCode(0x200d);

const DB = [
  "import { db } from './pool';",
  "const q = `SELECT * FROM users WHERE id = ${req.query.id}`;",
  "export function find(req) {",
  "  return db.query(`SELECT * FROM orders WHERE user = ${req.query.user}`);",
  "}",
  "",
].join("\n");

const CONFIG = ["export const config = {", '  stripeKey: "sk_live_REDACTED",', "};", ""].join("\n");

function setup(fake: FakeOptions = {}, limits?: Parameters<typeof createFixPrHandler>[0]) {
  const gh = fakeGitHub({ files: { "src/db.ts": DB, "src/config.ts": CONFIG }, ...fake });
  // These tests cover the GitHub request flow with stand-in code, so the server-side re-check
  // is stubbed here. It runs for real in tests/review2/fix-pr-recheck.test.ts.
  const POST = createFixPrHandler({ fetch: gh.fetch, now: () => NOW, recheck: () => ({ ok: true }), ...limits });
  return { gh, POST };
}

async function call(POST: (r: Request) => Promise<Response>, body: unknown, headers?: Record<string, string>) {
  const res = await POST(jsonRequest(body, headers));
  const text = await res.text();
  return { res, status: res.status, text, json: JSON.parse(text) as Record<string, unknown> };
}

const p1 = () =>
  makePatch({
    findingId: "sql1",
    ruleId: "inject.sql",
    file: "src/db.ts",
    startLine: 2,
    before: "const q = `SELECT * FROM users WHERE id = ${req.query.id}`;",
    after: 'const q = "SELECT * FROM users WHERE id = $1";',
  });
const p2 = () =>
  makePatch({
    findingId: "sql2",
    ruleId: "inject.sql",
    file: "src/db.ts",
    startLine: 4,
    before: "  return db.query(`SELECT * FROM orders WHERE user = ${req.query.user}`);",
    after: '  return db.query("SELECT * FROM orders WHERE user = $1",\n    [req.query.user]);',
  });
const p3 = () =>
  makePatch({
    findingId: "key1",
    ruleId: "config.cors",
    file: "src/config.ts",
    startLine: 2,
    before: '  stripeKey: "sk_live_REDACTED",',
    after: "  stripeKey: process.env.STRIPE_KEY,",
    summary: "Read the Stripe key from an environment variable.",
    followUps: ["Set STRIPE_KEY in your host"],
  });

describe("fix-pr: happy path", () => {
  it("makes the documented request sequence and lands every file in one commit", async () => {
    const { gh, POST } = setup();
    const r = await call(POST, requestBody({ patches: [p1(), p2(), p3()] }));
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { url: "https://github.com/acme/app/pull/42", branch: "drydock/fix-aaaaaaa-20261212101530", number: 42 });
    assert.equal(r.res.headers.get("cache-control"), "no-store");

    assert.deepEqual(gh.seq(), [
      "GET ",
      "GET /git/ref/heads/main",
      `GET /git/commits/${HEAD}`,
      `GET /git/trees/${TREE}?recursive=1`,
      `GET /contents/src/db.ts?ref=${HEAD}`,
      `GET /contents/src/config.ts?ref=${HEAD}`,
      "POST /git/blobs",
      "POST /git/blobs",
      "POST /git/trees",
      "POST /git/commits",
      "POST /git/refs",
      "POST /pulls",
    ]);

    // Every call: pinned host, manual redirects, the documented headers.
    for (const c of gh.calls) {
      assert.ok(c.url.startsWith("https://api.github.com/repos/acme/app"), c.url);
      assert.equal(c.redirect, "manual");
      assert.equal(c.headers.authorization, `Bearer ${TOKEN}`);
      assert.equal(c.headers.accept, "application/vnd.github+json");
      assert.equal(c.headers["x-github-api-version"], "2022-11-28");
      assert.equal(c.headers["user-agent"], "drydock");
      assert.ok(!c.url.includes(TOKEN));
      assert.ok(!JSON.stringify(c.body ?? "").includes(TOKEN));
    }

    const blobs = gh.calls.filter((c) => c.path.endsWith("/git/blobs")).map((c) => c.body as { content: string; encoding: string });
    assert.ok(blobs.every((b) => b.encoding === "utf-8"));
    // Two patches in one file, applied bottom-up: line 4 became two lines, line 2 still replaced correctly.
    assert.equal(
      blobs[0].content,
      [
        "import { db } from './pool';",
        'const q = "SELECT * FROM users WHERE id = $1";',
        "export function find(req) {",
        '  return db.query("SELECT * FROM orders WHERE user = $1",',
        "    [req.query.user]);",
        "}",
        "",
      ].join("\n"),
    );
    assert.equal(blobs[1].content, ["export const config = {", "  stripeKey: process.env.STRIPE_KEY,", "};", ""].join("\n"));

    const tree = gh.calls.find((c) => c.path.endsWith("/git/trees"))!.body as { base_tree: string; tree: Array<{ path: string; mode: string; type: string; sha: string }> };
    assert.equal(tree.base_tree, TREE);
    assert.deepEqual(tree.tree.map((t) => [t.path, t.mode, t.type]), [
      ["src/db.ts", "100644", "blob"],
      ["src/config.ts", "100644", "blob"],
    ]);

    const commits = gh.calls.filter((c) => c.path.endsWith("/git/commits") && c.method === "POST");
    assert.equal(commits.length, 1, "exactly one commit");
    const commit = commits[0].body as { message: string; tree: string; parents: string[] };
    assert.deepEqual(commit.parents, [HEAD]);
    assert.equal(commit.tree, "c".repeat(40));
    assert.match(commit.message, /^Fix 3 security issues found by Drydock\n\n/);
    assert.match(commit.message, /- src\/db\.ts:2: SQL injection/i);
    assert.match(commit.message, /- src\/config\.ts:2: /);

    const ref = gh.calls.find((c) => c.path.endsWith("/git/refs"))!.body as { ref: string; sha: string };
    assert.deepEqual(ref, { ref: "refs/heads/drydock/fix-aaaaaaa-20261212101530", sha: "d".repeat(40) });

    const pr = gh.calls.find((c) => c.path.endsWith("/pulls"))!.body as { title: string; head: string; base: string; body: string };
    assert.equal(pr.title, "Fix 3 security issues found by Drydock");
    assert.equal(pr.head, "drydock/fix-aaaaaaa-20261212101530");
    assert.equal(pr.base, "main");
    assert.match(pr.body, /### 1\. `src\/db\.ts` \(line 2\)/);
    assert.match(pr.body, /### 3\. `src\/config\.ts` \(line 2\)/);
    assert.match(pr.body, /\*\*Verification:\*\* parses/);
    assert.match(pr.body, /- \[ \] Set STRIPE\\_KEY in your host/);
    assert.match(pr.body, /- \[ \] Set STRIPE\\_KEY in your host/);
    assert.match(pr.body, /re-scanned every patched file/i);
    assert.match(pr.body, /Review each change and run your tests/);
  });

  it("uses a custom title, singular wording and keeps an executable file's mode", async () => {
    const { gh, POST } = setup({ files: { "bin/run.js": { content: "a\nrun(x)\n", mode: "100755" } } });
    const r = await call(
      POST,
      requestBody({ title: "Security fixes for @octocat", patches: [makePatch({ file: "bin/run.js", startLine: 2, before: "run(x)", after: "run(safe(x))" })] }),
    );
    assert.equal(r.status, 200, r.text);
    const pr = gh.calls.find((c) => c.path.endsWith("/pulls"))!.body as { title: string; body: string };
    assert.equal(pr.title, `Security fixes for @${ZWJ}octocat`);
    assert.match(pr.body, /found 1 security issue in/);
    const tree = gh.calls.find((c) => c.path.endsWith("/git/trees"))!.body as { tree: Array<{ mode: string }> };
    assert.equal(tree.tree[0].mode, "100755");
  });

  it("accepts the friendly owner/repo form and keeps CRLF line endings", async () => {
    const { gh, POST } = setup({ files: { "src/db.ts": DB.replace(/\n/g, "\r\n") } });
    const r = await call(POST, requestBody({ repo: "acme/app", patches: [p1(), p2()] }));
    assert.equal(r.status, 200, r.text);
    const blob = (gh.calls.find((c) => c.path.endsWith("/git/blobs"))!.body as { content: string }).content;
    assert.ok(!/[^\r]\n/.test(blob), "every line ending is still CRLF");
    assert.match(blob, /\$1",\r\n {4}\[req\.query\.user\]\);\r\n/);
  });

  it("notes a scanned commit that differs from the current head", async () => {
    const { gh, POST } = setup();
    const r = await call(POST, requestBody({ commit: "1234567abc", patches: [p1()] }));
    assert.equal(r.status, 200, r.text);
    const pr = gh.calls.find((c) => c.path.endsWith("/pulls"))!.body as { body: string };
    assert.match(pr.body, /Scanned at `1234567abc`; applied to `aaaaaaa`/);
  });

  it("keeps a byte-order mark and matches line 1 behind it", async () => {
    const { gh, POST } = setup({ files: { "a.ts": "\ufeffeval(x);\nok();\n" } });
    const r = await call(POST, requestBody({ patches: [makePatch({ file: "a.ts", startLine: 1, before: "eval(x);", after: "JSON.parse(x);" })] }));
    assert.equal(r.status, 200, r.text);
    const blob = (gh.calls.find((c) => c.path.endsWith("/git/blobs"))!.body as { content: string }).content;
    assert.equal(blob, "\ufeffJSON.parse(x);\nok();\n");
  });
});

describe("fix-pr: code that moved since the scan", () => {
  it("relocates `before` when the original lines no longer match", async () => {
    const shifted = "// new header\n// another line\n" + DB;
    const { gh, POST } = setup({ files: { "src/db.ts": shifted } });
    const r = await call(POST, requestBody({ patches: [p1()] }));
    assert.equal(r.status, 200, r.text);
    const blob = (gh.calls.find((c) => c.path.endsWith("/git/blobs"))!.body as { content: string }).content;
    assert.equal(blob.split("\n")[3], 'const q = "SELECT * FROM users WHERE id = $1";');
    const pr = gh.calls.find((c) => c.path.endsWith("/pulls"))!.body as { body: string };
    assert.match(pr.body, /\(line 4\)/);
    assert.match(pr.body, /code had moved since the scan/);
  });

  it("refuses with 409 and writes nothing when `before` is ambiguous", async () => {
    const dup = "// moved\n" + DB + "const q = `SELECT * FROM users WHERE id = ${req.query.id}`;\n";
    const { gh, POST } = setup({ files: { "src/db.ts": dup, "src/config.ts": CONFIG } });
    const r = await call(POST, requestBody({ patches: [p3(), p1()] }));
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.code, "conflict");
    assert.match(String(r.json.message), /more than once/);
    assert.deepEqual(gh.writes(), [], "no blob, tree, commit, branch or pull request");
  });

  it("refuses with 409 when `before` is gone, and when the file is gone", async () => {
    const { gh, POST } = setup({ files: { "src/db.ts": "export {};\n", "src/config.ts": CONFIG } });
    const r = await call(POST, requestBody({ patches: [p1()] }));
    assert.equal(r.status, 409);
    assert.match(String(r.json.message), /no longer in the file/);
    const r2 = await call(POST, requestBody({ patches: [makePatch({ file: "src/missing.ts" })] }));
    assert.equal(r2.status, 409);
    assert.deepEqual(gh.writes(), []);
  });

  it("refuses symlinks, submodules and files over 1 MB before reading them", async () => {
    const big = "x\n".repeat(600_000);
    const { gh, POST } = setup({ files: { link: { content: "target", mode: "120000" }, "big.js": big } });
    assert.equal((await call(POST, requestBody({ patches: [makePatch({ file: "link", startLine: 1, before: "target", after: "t" })] }))).status, 409);
    const r = await call(POST, requestBody({ patches: [makePatch({ file: "big.js", startLine: 1, before: "x", after: "y" })] }));
    assert.equal(r.status, 400);
    assert.match(String(r.json.message), /larger than 1 MB/);
    assert.ok(!gh.calls.some((c) => c.path.includes("/contents/")));
    assert.deepEqual(gh.writes(), []);
  });
});

describe("fix-pr: permissions", () => {
  it("returns 403 without writing when the token cannot push (no fork in v1)", async () => {
    const { gh, POST } = setup({ push: false });
    const r = await call(POST, requestBody());
    assert.equal(r.status, 403);
    assert.equal(r.json.code, "forbidden");
    assert.match(String(r.json.message), /can't push/);
    assert.match(String(r.json.message), /fork it on GitHub, then scan your fork/);
    assert.deepEqual(gh.seq(), ["GET "]);
  });

  it("returns 403 for archived repositories", async () => {
    const { POST } = setup({ archived: true });
    const r = await call(POST, requestBody());
    assert.equal(r.status, 403);
    assert.match(String(r.json.message), /archived/);
  });
});

describe("fix-pr: request validation", () => {
  it("rejects unverified patches with 400 before contacting GitHub", async () => {
    const { gh, POST } = setup();
    const unverified = [
      makePatch({ verification: { parses: true, findingGone: false, newFindings: 0, verified: false } }),
      makePatch({ verification: { parses: true, findingGone: false, newFindings: 0, verified: true } }),
      { ...makePatch(), verification: { parses: true, findingGone: true, newFindings: 0, verified: "true" } },
      { ...makePatch(), verification: undefined },
    ];
    for (const p of unverified) {
      const r = await call(POST, requestBody({ patches: [p1(), p] }));
      assert.equal(r.status, 400, JSON.stringify(p.verification));
      assert.equal(r.json.code, "bad_request");
    }
    assert.equal(gh.calls.length, 0);
  });

  it("rejects unsafe file paths with 400", async () => {
    const { gh, POST } = setup();
    const bad = ["../etc/passwd", "src/../../x.ts", "/etc/passwd", ".git/config", "src/.GIT/hooks/pre-commit", "a\\b.ts", "a\u0000b.ts", "src//db.ts", "./src/db.ts", "src/db.ts/", "C:/x.ts", "", 42];
    for (const file of bad) {
      const r = await call(POST, requestBody({ patches: [{ ...makePatch(), file }] }));
      assert.equal(r.status, 400, `accepted ${JSON.stringify(file)}`);
    }
    assert.equal(gh.calls.length, 0);
  });

  it("validates every field's type and size", async () => {
    const { gh, POST } = setup();
    const base = makePatch();
    const cases: unknown[] = [
      {},
      [],
      "x",
      requestBody({ token: "" }),
      requestBody({ token: "short" }),
      requestBody({ token: TOKEN + "\r\nX-Evil: 1" }),
      requestBody({ repo: "https://gitlab.com/acme/app" }),
      requestBody({ repo: "https://github.com/acme" }),
      requestBody({ commit: "not-a-sha" }),
      requestBody({ title: 5 }),
      requestBody({ title: "x".repeat(201) }),
      requestBody({ patches: [] }),
      requestBody({ patches: "nope" }),
      requestBody({ patches: Array.from({ length: 51 }, (_, i) => makePatch({ file: `f${i}.ts` })) }),
      requestBody({ patches: [{ ...base, startLine: 0 }] }),
      requestBody({ patches: [{ ...base, startLine: 1.5 }] }),
      requestBody({ patches: [{ ...base, startLine: 5, endLine: 4 }] }),
      requestBody({ patches: [{ ...base, endLine: base.endLine + 1 }] }),
      requestBody({ patches: [{ ...base, before: "a".repeat(20 * 1024 + 1) }] }),
      requestBody({ patches: [{ ...base, after: "é".repeat(10 * 1024 + 1) }] }),
      requestBody({ patches: [{ ...base, after: base.before }] }),
      requestBody({ patches: [{ ...base, before: "" }] }),
      requestBody({ patches: [{ ...base, after: "a\u0000b" }] }),
      requestBody({ patches: [{ ...base, source: "human" }] }),
      requestBody({ patches: [{ ...base, summary: 1 }] }),
      requestBody({ patches: [{ ...base, followUps: "rotate" }] }),
      requestBody({ patches: [{ ...base, followUps: [1] }] }),
      requestBody({ patches: [{ ...base, diff: undefined }] }),
      requestBody({ patches: [{ ...base, findingId: "../../x" }] }),
      requestBody({ patches: [{ ...base, ruleId: "not.a.rule" }] }),
      requestBody({ patches: [{ ...base, ruleId: "__proto__" }] }),
      requestBody({ patches: [makePatch({ startLine: 2 }), makePatch({ startLine: 2, before: "other", after: "x" })] }),
    ];
    for (const body of cases) {
      const r = await call(POST, body);
      assert.equal(r.status, 400, `accepted ${JSON.stringify(body).slice(0, 160)}`);
      assert.ok(!r.text.includes(TOKEN));
    }
    assert.equal(gh.calls.length, 0);
  });

  it("enforces content type and the 256 KB body cap", async () => {
    const { POST } = setup();
    const res = await POST(new Request("http://localhost/api/fix-pr", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" }));
    assert.equal(res.status, 415);
    const big = JSON.stringify(requestBody({ pad: "x".repeat(260 * 1024) }));
    const r = await call(POST, big);
    assert.equal(r.status, 413);
    assert.equal(r.json.code, "bad_request");
    assert.equal(r.res.headers.get("cache-control"), "no-store");
    assert.equal((await call(POST, "{nope")).status, 400);
  });

  it("refuses cross-site browser requests", async () => {
    const { gh, POST } = setup();
    const r = await call(POST, requestBody(), { "sec-fetch-site": "cross-site" });
    assert.equal(r.status, 403);
    assert.equal(gh.calls.length, 0);
  });
});

describe("fix-pr: GitHub error mapping", () => {
  const cases: Array<{ name: string; fail: FakeOptions["fail"]; status: number; code: string; match?: RegExp }> = [
    { name: "bad token", fail: { "GET ": { status: 401, body: { message: "Bad credentials" } } }, status: 401, code: "unauthorized", match: /rejected the token/ },
    { name: "unknown repo", fail: { "GET ": { status: 404, body: { message: "Not Found" } } }, status: 404, code: "not_found", match: /Repository access/ },
    {
      name: "primary rate limit",
      fail: { "GET ": { status: 403, body: { message: "API rate limit exceeded" }, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 120) } } },
      status: 429,
      code: "rate_limited",
    },
    {
      name: "secondary rate limit",
      fail: { "POST /git/blobs": { status: 403, body: { message: "You have exceeded a secondary rate limit." }, headers: { "retry-after": "60" } } },
      status: 429,
      code: "rate_limited",
    },
    { name: "429", fail: { "POST /git/trees": { status: 429, body: {} } }, status: 429, code: "rate_limited" },
    {
      name: "token without contents write",
      fail: { "POST /git/blobs": { status: 403, body: { message: "Resource not accessible by personal access token" } } },
      status: 403,
      code: "forbidden",
      match: /Contents: Read and write.*Resource not accessible/,
    },
    { name: "write answered 404", fail: { "POST /git/commits": { status: 404, body: { message: "Not Found" } } }, status: 403, code: "forbidden" },
    { name: "empty repository", fail: { "GET /git/ref/heads/main": { status: 409, body: { message: "Git Repository is empty." } } }, status: 409, code: "conflict" },
    { name: "validation failed on tree", fail: { "POST /git/trees": { status: 422, body: { message: "Invalid tree info" } } }, status: 502, code: "github_error", match: /Invalid tree info/ },
    { name: "server error", fail: { [`GET /git/commits/${HEAD}`]: { status: 503, body: {} } }, status: 502, code: "github_error" },
    { name: "redirect to another host", fail: { "GET ": { status: 301, headers: { location: "https://evil.example/repos/x" } } }, status: 502, code: "github_error" },
  ];
  for (const c of cases) {
    it(`maps ${c.name} to ${c.status} ${c.code}`, async () => {
      const { POST } = setup({ fail: c.fail });
      const r = await call(POST, requestBody({ patches: [p1()] }));
      assert.equal(r.status, c.status, r.text);
      assert.equal(r.json.code, c.code);
      if (c.match) assert.match(String(r.json.message), c.match);
      if (c.code === "rate_limited") {
        assert.ok(Number(r.res.headers.get("retry-after")) > 0);
        assert.ok(Number(r.json.retryAfter) > 0);
      }
    });
  }

  it("maps a network failure to 502", async () => {
    const POST = createFixPrHandler({
      fetch: async () => {
        throw new TypeError(`fetch failed for ${TOKEN}`);
      },
    });
    const r = await call(POST, requestBody());
    assert.equal(r.status, 502);
    assert.equal(r.json.code, "github_error");
    assert.ok(!r.text.includes(TOKEN));
  });
});

describe("fix-pr: cleanup on failure after the branch exists", () => {
  it("deletes the branch when opening the pull request fails", async () => {
    const { gh, POST } = setup({ fail: { "POST /pulls": { status: 500, body: { message: "boom" } } } });
    const r = await call(POST, requestBody({ patches: [p1()] }));
    assert.equal(r.status, 502);
    const seq = gh.seq();
    assert.equal(seq[seq.length - 2], "POST /pulls");
    assert.equal(seq[seq.length - 1], "DELETE /git/refs/heads/drydock/fix-aaaaaaa-20261212101530");
  });

  it("deletes the branch and reports a duplicate pull request as 409", async () => {
    const { gh, POST } = setup({ fail: { "POST /pulls": { status: 422, body: { message: "Validation Failed: A pull request already exists for acme:x." } } } });
    const r = await call(POST, requestBody({ patches: [p1()] }));
    assert.equal(r.status, 409);
    assert.ok(gh.seq().some((s) => s.startsWith("DELETE /git/refs/heads/drydock/")));
  });

  it("reports the original error even if the cleanup fails too", async () => {
    const { POST } = setup({
      fail: {
        "POST /pulls": { status: 403, body: { message: "Resource not accessible by personal access token" } },
        "DELETE /git/refs/heads/drydock/fix-aaaaaaa-20261212101530": { status: 500 },
      },
    });
    const r = await call(POST, requestBody({ patches: [p1()] }));
    assert.equal(r.status, 403);
    assert.match(String(r.json.message), /Pull requests: Read and write/);
  });

  it("does not delete anything when failing before the branch exists", async () => {
    const { gh, POST } = setup({ fail: { "POST /git/commits": { status: 500 } } });
    await call(POST, requestBody({ patches: [p1()] }));
    assert.ok(!gh.calls.some((c) => c.method === "DELETE"));
    assert.ok(!gh.calls.some((c) => c.path.endsWith("/git/refs")));
  });

  it("retries once with a suffix when the branch name is taken", async () => {
    const { gh, POST } = setup({
      fail: { "POST /git/refs": (_c, n) => (n === 1 ? { status: 422, body: { message: "Reference already exists" } } : undefined) },
    });
    const r = await call(POST, requestBody({ patches: [p1()] }));
    assert.equal(r.status, 200, r.text);
    assert.match(String(r.json.branch), /^drydock\/fix-aaaaaaa-20261212101530-[0-9a-f]{4}$/);
    assert.equal(gh.calls.filter((c) => c.path.endsWith("/git/refs")).length, 2);
  });
});

describe("fix-pr: token safety", () => {
  it("scrubs the token from GitHub error text and never logs it", async () => {
    const logged: string[] = [];
    const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
    for (const k of Object.keys(saved) as Array<keyof typeof saved>) console[k] = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
    try {
      const echoes: Array<FakeOptions["fail"]> = [
        { "POST /git/trees": { status: 422, body: { message: `Invalid token ${TOKEN} in request` } } },
        { "GET ": { status: 403, body: { message: `Forbidden for ${TOKEN}` } } },
        { "POST /pulls": { status: 422, body: { message: `Validation Failed ${TOKEN}` } } },
      ];
      for (const fail of echoes) {
        const { POST } = setup({ fail });
        const r = await call(POST, requestBody({ patches: [p1()] }));
        assert.ok(r.status >= 400);
        assert.ok(!r.text.includes(TOKEN), r.text);
        assert.ok(!r.text.includes("github_pat_"), r.text);
      }
      // An internal error whose message contains the token.
      const POST = createFixPrHandler({
        fetch: fakeGitHub({ files: { "src/db.ts": DB } }).fetch,
        recheck: () => ({ ok: true }),
        now: () => {
          throw new Error(`clock broke near ${TOKEN}`);
        },
      });
      const r = await call(POST, requestBody({ patches: [p1()] }));
      assert.equal(r.status, 500);
      assert.equal(r.json.code, "internal");
      assert.ok(!r.text.includes(TOKEN));
      assert.ok(logged.length > 0, "the internal error is logged");
    } finally {
      Object.assign(console, saved);
    }
    for (const line of logged) assert.ok(!line.includes(TOKEN) && !line.includes("github_pat_"), line);
  });
});

describe("fix-pr: time limits", () => {
  const hanging = async (_url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });

  it("gives up on a GitHub call that takes too long", async () => {
    const POST = createFixPrHandler({ fetch: hanging, callTimeoutMs: 50 });
    const r = await call(POST, requestBody());
    assert.equal(r.status, 502);
    assert.match(String(r.json.message), /too long/);
  });

  it("stops the whole operation at the overall deadline", async () => {
    const POST = createFixPrHandler({ fetch: hanging, callTimeoutMs: 10_000, overallTimeoutMs: 80 });
    const started = Date.now();
    const r = await call(POST, requestBody());
    assert.ok(Date.now() - started < 2000);
    assert.equal(r.status, 502);
    assert.match(String(r.json.message), /longer than a minute|too long/);
  });
});

describe("fix-pr: abuse limits", () => {
  it("limits pull requests per client, and invalid requests do not use up the limit", async () => {
    const { POST } = setup({}, { limits: { prsPerWindow: 2 } });
    const ip = { "x-forwarded-for": "203.0.113.9" };
    for (let i = 0; i < 3; i++) assert.equal((await call(POST, requestBody({ patches: [] }), ip)).status, 400);
    assert.equal((await call(POST, requestBody({ patches: [p1()] }), ip)).status, 200);
    assert.equal((await call(POST, requestBody({ patches: [p1()] }), ip)).status, 200);
    const r = await call(POST, requestBody({ patches: [p1()] }), ip);
    assert.equal(r.status, 429);
    assert.equal(r.json.code, "rate_limited");
    assert.ok(Number(r.res.headers.get("retry-after")) > 0);
    // Another client is unaffected.
    assert.equal((await call(POST, requestBody({ patches: [p1()] }), { "x-forwarded-for": "203.0.113.10" })).status, 200);
  });

  it("limits concurrent pull requests", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const gh = fakeGitHub({ files: { "src/db.ts": DB } });
    const POST = createFixPrHandler({
      fetch: async (u, init) => {
        await gate;
        return gh.fetch(u, init);
      },
      limits: { maxConcurrent: 1 },
      recheck: () => ({ ok: true }),
    });
    const first = POST(jsonRequest(requestBody({ patches: [p1()] })));
    const second = await call(POST, requestBody({ patches: [p1()] }));
    assert.equal(second.status, 429);
    release();
    assert.equal((await first).status, 200);
  });
});

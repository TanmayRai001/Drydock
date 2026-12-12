/** POST /api/fix and GET /api/ai-status, called directly (no dev server). */
import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import { aiStatusResponse as aiStatus } from "../../src/server/fix/ai-status";
import { POST } from "../../src/app/api/fix/route";
import { fixDeps } from "../../src/engine/llm";
import { AiError } from "../../src/engine/llm/errors";
import { FIX_LIMITS } from "../../src/server/fix/protocol";
import { captureConsole, FAKE_KEY, fakePatch, FIXED_CODE, jsonResponse, makeFinding, mockGlobalFetch, modelJson, ollamaReply, withEnv } from "./helpers";

let ip = 1;
const nextIp = () => `203.0.113.${ip++}`;

function req(body: unknown, opts: { ip?: string; headers?: Record<string, string>; raw?: string } = {}): Request {
  return new Request("http://localhost/api/fix", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": opts.ip ?? nextIp(), ...opts.headers },
    body: opts.raw ?? JSON.stringify(body),
  });
}

const restoreEnv = withEnv({ SHIPCHECK_ENABLE_OLLAMA: "1", SHIPCHECK_ALLOW_LOCAL: undefined, SHIPCHECK_OLLAMA_URL: "http://127.0.0.1:11434", SHIPCHECK_AI_HOSTS: undefined, SHIPCHECK_ALLOW_BYO_KEY: undefined });
after(restoreEnv);

const realPatchFn = fixDeps.patchFromReplacement;
let restoreFetch: (() => void) | undefined;
afterEach(() => {
  fixDeps.patchFromReplacement = realPatchFn;
  restoreFetch?.();
  restoreFetch = undefined;
});

async function body(res: Response) {
  return JSON.parse(await res.text());
}

describe("POST /api/fix: validation", () => {
  it("requires JSON and caps the body at 32 KB", async () => {
    const r1 = await POST(new Request("http://localhost/api/fix", { method: "POST", headers: { "content-type": "text/plain", "x-forwarded-for": nextIp() }, body: "{}" }));
    assert.equal(r1.status, 415);
    assert.equal((await body(r1)).code, "bad_request");

    const big = JSON.stringify({ finding: makeFinding({ fixPrompt: "x".repeat(FIX_LIMITS.maxBodyBytes) }), provider: { provider: "none" } });
    const r2 = await POST(req(null, { raw: big }));
    assert.equal(r2.status, 413);

    const r3 = await POST(req(null, { raw: "{not json" }));
    assert.equal(r3.status, 400);
    assert.equal((await body(r3)).code, "bad_request");
  });

  it("rejects malformed findings and providers with field-level messages", async () => {
    const bad: [unknown, RegExp][] = [
      [{ provider: { provider: "none" } }, /finding/],
      [{ finding: makeFinding(), provider: { provider: "gpt" } }, /provider\.provider/],
      [{ finding: makeFinding({ ruleId: "made.up" }), provider: { provider: "none" } }, /not a Shipcheck rule/],
      [{ finding: makeFinding({ severity: "apocalyptic" as never }), provider: { provider: "none" } }, /severity/],
      [{ finding: makeFinding({ id: "../../etc" }), provider: { provider: "none" } }, /finding\.id/],
      [{ finding: makeFinding({ context: { startLine: 5, endLine: 2, code: "x" } }), provider: { provider: "none" } }, /endLine/],
      [{ finding: makeFinding({ context: { startLine: 1, endLine: 50, code: "x" } }), provider: { provider: "none" } }, /line range/],
      [{ finding: makeFinding(), provider: { provider: "anthropic", apiKey: 12 } }, /apiKey/],
      [{ finding: makeFinding(), provider: { provider: "anthropic", model: "a\nb" } }, /provider\.model/],
      [[1, 2], /body/],
    ];
    for (const [b, msg] of bad) {
      const res = await POST(req(b));
      assert.equal(res.status, 400, JSON.stringify(b).slice(0, 80));
      const j = await body(res);
      assert.equal(j.code, "bad_request");
      assert.match(j.message, msg);
    }
  });

  it("rejects cross-site browser requests", async () => {
    const res = await POST(req({ finding: makeFinding(), provider: { provider: "none" } }, { headers: { "sec-fetch-site": "cross-site" } }));
    assert.equal(res.status, 403);
  });

  it("provider none returns 200 with a note and no-store headers", async () => {
    const res = await POST(req({ finding: makeFinding(), provider: { provider: "none" } }));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    const j = await body(res);
    assert.equal(j.explanation, null);
    assert.equal(j.patch, null);
    assert.equal(typeof j.note, "string");
  });
});

describe("POST /api/fix: providers", () => {
  it("returns a verified patch and the explanation (200)", async () => {
    const m = mockGlobalFetch(() => ollamaReply(modelJson("Joins input into SQL. Now uses a parameter.", FIXED_CODE)));
    restoreFetch = m.restore;
    fixDeps.patchFromReplacement = (f, code) => fakePatch(f, code, true);
    const res = await POST(req({ finding: { ...makeFinding(), patch: { bogus: true }, extra: 1 }, provider: { provider: "ollama", model: "coder:7b", baseUrl: "http://10.0.0.1:9999" } }));
    assert.equal(res.status, 200);
    const j = await body(res);
    assert.equal(j.explanation, "Joins input into SQL. Now uses a parameter.");
    assert.equal(j.patch.after, FIXED_CODE);
    assert.equal(m.calls[0].url, "http://127.0.0.1:11434/api/chat", "client baseUrl ignored for ollama");
  });

  it("an unverified AI patch is dropped with the note", async () => {
    restoreFetch = mockGlobalFetch(() => ollamaReply(modelJson("Explanation.", FIXED_CODE))).restore;
    fixDeps.patchFromReplacement = (f, code) => fakePatch(f, code, false);
    const j = await body(await POST(req({ finding: makeFinding(), provider: { provider: "ollama", model: "coder:7b" } })));
    assert.equal(j.patch, null);
    assert.equal(j.note, "The AI's patch didn't pass verification, so it isn't shown.");
  });

  it("403 when Ollama is disabled on the server", async () => {
    const restore = withEnv({ SHIPCHECK_ENABLE_OLLAMA: undefined });
    try {
      const res = await POST(req({ finding: makeFinding(), provider: { provider: "ollama", model: "coder:7b" } }));
      assert.equal(res.status, 403);
      assert.equal((await body(res)).code, "provider_not_allowed");
    } finally {
      restore();
    }
  });

  it("403 for SSRF-style base URLs, without echoing the URL or key", async () => {
    for (const baseUrl of ["https://169.254.169.254/latest", "http://api.example.com/v1", "https://user:pw@api.example.com/v1", "https://0x7f000001/v1", "https://[::1]/v1", "https://10.0.0.1/v1"]) {
      const res = await POST(req({ finding: makeFinding(), provider: { provider: "openai-compatible", model: "m", apiKey: FAKE_KEY, baseUrl } }));
      assert.equal(res.status, 403, baseUrl);
      const text = await res.text();
      assert.equal(JSON.parse(text).code, "provider_not_allowed");
      assert.ok(!text.includes(FAKE_KEY));
      assert.ok(!text.includes(baseUrl));
    }
  });

  it("only hosts in SHIPCHECK_AI_HOSTS when it is set", async () => {
    const restore = withEnv({ SHIPCHECK_AI_HOSTS: "api.example.com" });
    try {
      const res = await POST(req({ finding: makeFinding(), provider: { provider: "openai-compatible", model: "m", apiKey: FAKE_KEY, baseUrl: "https://api.other.com/v1" } }));
      assert.equal(res.status, 403);
    } finally {
      restore();
    }
  });

  it("maps provider failures to 502 and timeouts to 504; the key never appears in responses or logs", async () => {
    restoreFetch = mockGlobalFetch(() => jsonResponse({ error: { message: `invalid key ${FAKE_KEY}` } }, 401)).restore;
    const { result: res, output } = await captureConsole(() => POST(req({ finding: makeFinding(), provider: { provider: "anthropic", model: "m", apiKey: FAKE_KEY } })));
    assert.equal(res.status, 502);
    const text = await res.text();
    assert.equal(JSON.parse(text).code, "provider_error");
    assert.ok(!text.includes(FAKE_KEY));
    assert.ok(!output.includes(FAKE_KEY));

    restoreFetch();
    restoreFetch = mockGlobalFetch(() => {
      throw new AiError("timeout", "Ollama didn't answer within 90 seconds.");
    }).restore;
    const t = await POST(req({ finding: makeFinding(), provider: { provider: "ollama", model: "coder:7b" } }));
    assert.equal(t.status, 504);
    assert.equal((await body(t)).code, "timeout");
  });

  it("a patch engine that throws (with the key in its message) is treated as unverified and nothing leaks", async () => {
    restoreFetch = mockGlobalFetch(() => ollamaReply(modelJson("Explanation.", FIXED_CODE))).restore;
    fixDeps.patchFromReplacement = () => {
      throw new Error(`boom ${FAKE_KEY}`);
    };
    const { result: res, output } = await captureConsole(() => POST(req({ finding: makeFinding(), provider: { provider: "ollama", model: "coder:7b" } })));
    assert.equal(res.status, 200);
    assert.equal((await body(res)).patch, null);
    assert.ok(!output.includes(FAKE_KEY));
  });

  it("rate limits AI fixes per client (20 per 10 minutes) with Retry-After", async () => {
    restoreFetch = mockGlobalFetch(() => ollamaReply(modelJson("Explanation.", FIXED_CODE))).restore;
    fixDeps.patchFromReplacement = () => null;
    const client = "198.51.100.77";
    for (let i = 0; i < FIX_LIMITS.fixesPerWindow; i++) {
      const res = await POST(req({ finding: makeFinding(), provider: { provider: "ollama", model: "coder:7b" } }, { ip: client }));
      assert.equal(res.status, 200, `request ${i + 1}`);
    }
    const limited = await POST(req({ finding: makeFinding(), provider: { provider: "ollama", model: "coder:7b" } }, { ip: client }));
    assert.equal(limited.status, 429);
    assert.equal((await body(limited)).code, "rate_limited");
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
    // Another client is unaffected.
    const other = await POST(req({ finding: makeFinding(), provider: { provider: "ollama", model: "coder:7b" } }));
    assert.equal(other.status, 200);
  });
});

describe("GET /api/ai-status", () => {
  const statusReq = () => new Request("http://localhost/api/ai-status", { headers: { "x-forwarded-for": nextIp() } });

  it("reports Ollama disabled and BYO key allowed by default", async () => {
    const restore = withEnv({ SHIPCHECK_ENABLE_OLLAMA: undefined, SHIPCHECK_ALLOW_LOCAL: undefined });
    const m = mockGlobalFetch(() => jsonResponse({}));
    try {
      const res = await aiStatus(statusReq());
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.deepEqual(await body(res), { ollama: { enabled: false }, byoKey: true });
      assert.equal(m.calls.length, 0, "no probe when disabled");
    } finally {
      m.restore();
      restore();
    }
  });

  it("lists installed models when enabled, and omits them when Ollama is unreachable", async () => {
    restoreFetch = mockGlobalFetch(() => jsonResponse({ models: [{ name: "coder:7b" }] })).restore;
    assert.deepEqual(await body(await aiStatus(statusReq())), { ollama: { enabled: true, baseUrl: "http://127.0.0.1:11434", models: ["coder:7b"] }, byoKey: true });
    restoreFetch();
    restoreFetch = mockGlobalFetch(() => {
      throw new TypeError("fetch failed");
    }).restore;
    assert.deepEqual(await body(await aiStatus(statusReq())), { ollama: { enabled: true, baseUrl: "http://127.0.0.1:11434" }, byoKey: true });
  });

  it("reports BYO key off when the server disables it", async () => {
    const restore = withEnv({ SHIPCHECK_ALLOW_BYO_KEY: "0", SHIPCHECK_ENABLE_OLLAMA: undefined });
    try {
      assert.equal((await body(await aiStatus(statusReq()))).byoKey, false);
    } finally {
      restore();
    }
  });
});

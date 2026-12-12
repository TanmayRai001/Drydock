/** Provider request shapes and error mapping, with fetch mocked (no network). */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { AiError } from "../../src/engine/llm/errors";
import { requestJson } from "../../src/engine/llm/http";
import { transport, type FetchLike } from "../../src/engine/llm/net";
import { ANTHROPIC_VERSION, anthropicComplete } from "../../src/engine/llm/providers/anthropic";
import { listOllamaModels, ollamaComplete, REPLY_SCHEMA } from "../../src/engine/llm/providers/ollama";
import { openAiCompatibleComplete } from "../../src/engine/llm/providers/openai-compatible";
import { FAKE_KEY, jsonResponse, mockGlobalFetch, ollamaReply, type Call } from "./helpers";

const prompt = { system: "SYS", user: "USER" };
const ollamaTarget = { url: "http://127.0.0.1:11434/api/chat", model: "coder:7b", timeoutMs: 5000, numCtx: 8192 };
const anthropicTarget = { url: "https://api.anthropic.com/v1/messages", model: "claude-model-from-settings", apiKey: FAKE_KEY, timeoutMs: 5000 };
const openAiTarget = { url: "https://api.example.com/v1/chat/completions", model: "some-model", apiKey: FAKE_KEY, timeoutMs: 5000 };

let restore: (() => void) | undefined;
const savedGuarded = transport.guardedFetch;
afterEach(() => {
  restore?.();
  restore = undefined;
  transport.guardedFetch = savedGuarded;
});

function mockGuarded(responder: (c: Call) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  transport.guardedFetch = (async (url, init) => {
    const c: Call = { url, init };
    calls.push(c);
    return responder(c);
  }) as FetchLike;
  return calls;
}

function assertNoKey(text: string) {
  assert.ok(!text.includes(FAKE_KEY), `key leaked: ${text}`);
  assert.ok(!text.includes(FAKE_KEY.slice(-12)), `key fragment leaked: ${text}`);
}

describe("ollama provider", () => {
  it("POSTs /api/chat with stream false, a JSON-schema format, low temperature and num_ctx", async () => {
    const m = mockGlobalFetch(() => ollamaReply('{"explanation":"e","replacement":"r"}'));
    restore = m.restore;
    const out = await ollamaComplete(ollamaTarget, { prompt });
    assert.equal(out, '{"explanation":"e","replacement":"r"}');
    assert.equal(m.calls.length, 1);
    const { url, init } = m.calls[0];
    assert.equal(url, "http://127.0.0.1:11434/api/chat");
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error", "redirects are never followed");
    const body = JSON.parse(init.body!);
    assert.equal(body.model, "coder:7b");
    assert.equal(body.stream, false);
    assert.deepEqual(body.format, REPLY_SCHEMA);
    assert.equal(body.options.num_ctx, 8192);
    assert.ok(body.options.temperature <= 0.2);
    assert.deepEqual(body.messages, [
      { role: "system", content: "SYS" },
      { role: "user", content: "USER" },
    ]);
  });

  it("maps a missing model (404) to provider_error with Ollama's own hint", async () => {
    restore = mockGlobalFetch(() => jsonResponse({ error: 'model "nope" not found, try pulling it first' }, 404)).restore;
    await assert.rejects(ollamaComplete(ollamaTarget, { prompt }), (e: AiError) => e.code === "provider_error" && /ollama list/.test(e.message) && /not found/.test(e.message));
  });

  it("maps a refused connection to a 'is it running' message", async () => {
    restore = mockGlobalFetch(() => {
      throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:11434"), { code: "ECONNREFUSED" }) });
    }).restore;
    await assert.rejects(ollamaComplete(ollamaTarget, { prompt }), (e: AiError) => e.code === "provider_error" && /ollama serve/.test(e.message));
  });

  it("lists installed models from /api/tags, filtering junk; null when unreachable", async () => {
    const m = mockGlobalFetch(() => jsonResponse({ models: [{ name: "coder:7b" }, { name: "x<script>" }, { model: "other:q4" }, { name: "coder:7b" }, 5] }));
    restore = m.restore;
    assert.deepEqual(await listOllamaModels("http://127.0.0.1:11434"), ["coder:7b", "other:q4"]);
    assert.equal(m.calls[0].url, "http://127.0.0.1:11434/api/tags");
    assert.equal(m.calls[0].init.method, "GET");
    m.restore();
    restore = mockGlobalFetch(() => {
      throw new TypeError("fetch failed");
    }).restore;
    assert.equal(await listOllamaModels("http://127.0.0.1:11434"), null);
  });
});

describe("anthropic provider", () => {
  it("sends the Messages API shape with x-api-key and anthropic-version, and no sampling params", async () => {
    const m = mockGlobalFetch(() => jsonResponse({ content: [{ type: "thinking", thinking: "" }, { type: "text", text: "{\"a\":" }, { type: "text", text: "1}" }], stop_reason: "end_turn" }));
    restore = m.restore;
    assert.equal(await anthropicComplete(anthropicTarget, { prompt }), '{"a":1}');
    const { url, init } = m.calls[0];
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    assert.equal(init.headers!["x-api-key"], FAKE_KEY);
    assert.equal(init.headers!["anthropic-version"], ANTHROPIC_VERSION);
    assert.equal(init.headers!["content-type"], "application/json");
    assert.equal(init.headers!.authorization, undefined);
    const body = JSON.parse(init.body!);
    assert.equal(body.model, "claude-model-from-settings");
    assert.equal(body.system, "SYS");
    assert.deepEqual(body.messages, [{ role: "user", content: "USER" }]);
    assert.ok(body.max_tokens >= 4096);
    for (const k of ["temperature", "top_p", "top_k", "stream"]) assert.equal(k in body, false, k);
  });

  it("treats a refusal as a provider error", async () => {
    restore = mockGlobalFetch(() => jsonResponse({ content: [], stop_reason: "refusal" })).restore;
    await assert.rejects(anthropicComplete(anthropicTarget, { prompt }), (e: AiError) => e.code === "provider_error" && /declined/.test(e.message));
  });

  it("maps 401 to a key message and scrubs an echoed key from the provider's text", async () => {
    restore = mockGlobalFetch(() => jsonResponse({ type: "error", error: { type: "authentication_error", message: `invalid x-api-key: ${FAKE_KEY}` } }, 401)).restore;
    await assert.rejects(anthropicComplete(anthropicTarget, { prompt }), (e: AiError) => {
      assertNoKey(e.message);
      assertNoKey(String(e.stack));
      return e.code === "provider_error" && /rejected the API key/.test(e.message);
    });
  });

  it("maps overload (529) and rate limits (429) to provider_error", async () => {
    for (const status of [429, 500, 529]) {
      restore?.();
      restore = mockGlobalFetch(() => jsonResponse({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, status)).restore;
      await assert.rejects(anthropicComplete(anthropicTarget, { prompt }), (e: AiError) => e.code === "provider_error");
    }
  });
});

describe("openai-compatible provider", () => {
  it("uses the guarded transport with a bearer key and the chat completions shape", async () => {
    const calls = mockGuarded(() => jsonResponse({ choices: [{ message: { role: "assistant", content: "hello" }, finish_reason: "stop" }] }));
    // A global fetch that would succeed proves the guarded path is the one used.
    const g = mockGlobalFetch(() => jsonResponse({}));
    restore = g.restore;
    assert.equal(await openAiCompatibleComplete(openAiTarget, { prompt }), "hello");
    assert.equal(g.calls.length, 0, "never uses the unguarded fetch");
    const { url, init } = calls[0];
    assert.equal(url, "https://api.example.com/v1/chat/completions");
    assert.equal(init.headers!.authorization, `Bearer ${FAKE_KEY}`);
    const body = JSON.parse(init.body!);
    assert.deepEqual(Object.keys(body).sort(), ["messages", "model", "stream"]);
    assert.equal(body.stream, false);
    assert.equal(body.messages[0].role, "system");
  });

  it("accepts content given as an array of text parts", async () => {
    mockGuarded(() => jsonResponse({ choices: [{ message: { content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] } }] }));
    assert.equal(await openAiCompatibleComplete(openAiTarget, { prompt }), "ab");
  });

  it("maps errors without leaking the key, even when the provider echoes a masked key", async () => {
    const masked = `${FAKE_KEY.slice(0, 10)}****${FAKE_KEY.slice(-8)}`;
    mockGuarded(() => jsonResponse({ error: { message: `Incorrect API key provided: ${masked}. You can find your API key at ...`, type: "invalid_request_error" } }, 401));
    await assert.rejects(openAiCompatibleComplete(openAiTarget, { prompt }), (e: AiError) => {
      assert.ok(!e.message.includes(FAKE_KEY.slice(-8)), e.message);
      assert.ok(!e.message.includes(FAKE_KEY.slice(0, 10)), e.message);
      return e.code === "provider_error";
    });
  });

  it("content filter and empty choices are provider errors", async () => {
    mockGuarded(() => jsonResponse({ choices: [{ message: { content: null }, finish_reason: "content_filter" }] }));
    await assert.rejects(openAiCompatibleComplete(openAiTarget, { prompt }), (e: AiError) => e.code === "provider_error");
    mockGuarded(() => jsonResponse({ choices: [] }));
    await assert.rejects(openAiCompatibleComplete(openAiTarget, { prompt }), (e: AiError) => e.code === "provider_error");
  });

  it("a redirect response is refused", async () => {
    mockGuarded(() => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }));
    await assert.rejects(openAiCompatibleComplete(openAiTarget, { prompt }), (e: AiError) => e.code === "provider_error" && /redirect/.test(e.message));
  });
});

describe("requestJson: timeouts, aborts and caps", () => {
  const hang: FetchLike = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal!.reason));
    });

  it("times out with code timeout", async () => {
    const started = Date.now();
    await assert.rejects(requestJson(hang, "http://x/api", { providerName: "Ollama", timeoutMs: 50, maxBytes: 100 }), (e: AiError) => e.code === "timeout" && /didn't answer/.test(e.message));
    assert.ok(Date.now() - started < 2000);
  });

  it("stops when the caller aborts", async () => {
    const ac = new AbortController();
    const p = requestJson(hang, "http://x/api", { providerName: "Ollama", timeoutMs: 10_000, maxBytes: 100, signal: ac.signal });
    setTimeout(() => ac.abort(), 20);
    await assert.rejects(p, (e: AiError) => e.code === "aborted");
    await assert.rejects(requestJson(hang, "http://x/api", { providerName: "Ollama", timeoutMs: 10_000, maxBytes: 100, signal: AbortSignal.abort() }), (e: AiError) => e.code === "aborted");
  });

  it("the timeout also covers a body that trickles forever", async () => {
    const slowBody: FetchLike = async (_u, init) =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode("{"));
            init.signal?.addEventListener("abort", () => c.error(init.signal!.reason));
          },
        }),
      );
    await assert.rejects(requestJson(slowBody, "http://x", { providerName: "P", timeoutMs: 50, maxBytes: 1000 }), (e: AiError) => e.code === "timeout");
  });

  it("refuses replies larger than the cap", async () => {
    const big: FetchLike = async () => new Response("x".repeat(5000));
    await assert.rejects(requestJson(big, "http://x", { providerName: "P", timeoutMs: 1000, maxBytes: 1000 }), (e: AiError) => e.code === "provider_error" && /larger/.test(e.message));
  });

  it("non-JSON success bodies are provider errors", async () => {
    const html: FetchLike = async () => new Response("<html>login</html>", { status: 200 });
    await assert.rejects(requestJson(html, "http://x", { providerName: "P", timeoutMs: 1000, maxBytes: 1000 }), (e: AiError) => e.code === "provider_error");
  });
});

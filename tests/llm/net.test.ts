/** SSRF defences: IP classification, base URL validation and the connect-time DNS guard. */
import assert from "node:assert/strict";
import type { LookupAddress } from "node:dns";
import { describe, it } from "node:test";
import { AiError } from "../../src/engine/llm/errors";
import { requestJson } from "../../src/engine/llm/http";
import { BLOCKED_CODE, createSafeLookup, httpsGuardedFetch, isPublicIp, parseHostAllowList, validateRemoteBaseUrl } from "../../src/engine/llm/net";
import { readAiPolicy, resolveProvider } from "../../src/engine/llm/policy";
import { FAKE_KEY } from "./helpers";

describe("isPublicIp", () => {
  const notPublic = [
    "127.0.0.1",
    "127.255.255.254",
    "10.0.0.1",
    "10.255.1.2",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "198.18.0.1",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:169.254.169.254",
    "64:ff9b::a9fe:a9fe",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
    "2001:db8::1",
    "2002:7f00:1::1",
    "2001:0:4136:e378::1",
    "not-an-ip",
    "",
  ];
  for (const ip of notPublic) it(`rejects ${ip || "(empty)"}`, () => assert.equal(isPublicIp(ip), false));

  for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "2a00:1450:4001::200e"]) {
    it(`accepts ${ip}`, () => assert.equal(isPublicIp(ip), true));
  }
});

describe("validateRemoteBaseUrl", () => {
  const rejected: [string, RegExp][] = [
    ["http://api.example.com/v1", /https/],
    ["https://127.0.0.1/v1", /IP address/],
    ["https://10.0.0.5/v1", /IP address/],
    ["https://169.254.169.254/latest/meta-data", /IP address/],
    ["https://[::1]/v1", /IP address/],
    ["https://[::ffff:127.0.0.1]/v1", /IP address/],
    ["https://2130706433/v1", /IP address/], // decimal 127.0.0.1
    ["https://0x7f000001/v1", /IP address/], // hex 127.0.0.1
    ["https://0x7f.0.0.1/v1", /IP address/],
    ["https://0177.0.0.1/v1", /IP address/], // octal
    ["https://127.1/v1", /IP address/],
    ["https://user@api.example.com/v1", /user name or password/],
    ["https://user:pass@api.example.com/v1", /user name or password/],
    ["https://api.example.com@127.0.0.1/v1", /user name or password/],
    ["https://localhost/v1", /public host name|local or internal/],
    ["https://localhost./v1", /end with a dot/],
    ["https://api.example.com./v1", /end with a dot/],
    ["https://foo.localhost/v1", /local or internal/],
    ["https://metadata.google.internal/computeMetadata/v1", /local or internal/],
    ["https://printer.local/v1", /local or internal/],
    ["https://router.home.arpa/v1", /local or internal/],
    ["https://api.example.com:8080/v1", /port/],
    ["https://api.example.com:22/v1", /port/],
    ["https://api.example.com/v1?x=1", /query/],
    ["https://api.example.com/v1#x", /query/],
    ["https://intranet/v1", /public host name/],
    ["ftp://api.example.com/", /https/],
    ["file:///etc/passwd", /https/],
    ["not a url", /valid URL|characters/],
    ["", /base URL/],
  ];
  for (const [url, reason] of rejected) {
    it(`rejects ${url || "(empty)"}`, () => {
      const r = validateRemoteBaseUrl(url, null);
      assert.equal(r.ok, false);
      assert.match(r.reason ?? "", reason);
      if (url) assert.ok(!(r.reason ?? "").includes(url), "never echoes the URL");
    });
  }

  it("rejects non-strings and very long input", () => {
    assert.equal(validateRemoteBaseUrl(undefined, null).ok, false);
    assert.equal(validateRemoteBaseUrl(42, null).ok, false);
    assert.equal(validateRemoteBaseUrl(`https://a.com/${"x".repeat(400)}`, null).ok, false);
  });

  it("accepts public https hosts and normalises the base", () => {
    assert.deepEqual(validateRemoteBaseUrl("https://API.Example.com/v1/", null), { ok: true, url: "https://api.example.com/v1", hostname: "api.example.com" });
    assert.equal(validateRemoteBaseUrl("https://openrouter.ai/api/v1", null).url, "https://openrouter.ai/api/v1");
    assert.equal(validateRemoteBaseUrl("https://api.example.com:443/v1", null).ok, true, "explicit default port is fine");
    // Dot segments are resolved by the URL parser and can only move within the same host.
    assert.equal(validateRemoteBaseUrl("https://api.example.com/v1/%2e%2e/admin", null).url, "https://api.example.com/admin");
  });

  it("honours the SHIPCHECK_AI_HOSTS allow-list, including *.suffix entries", () => {
    const allow = parseHostAllowList(" api.openai.com, *.example.org ,");
    assert.deepEqual(allow, ["api.openai.com", "*.example.org"]);
    assert.equal(validateRemoteBaseUrl("https://api.openai.com/v1", allow).ok, true);
    assert.equal(validateRemoteBaseUrl("https://llm.example.org/v1", allow).ok, true);
    assert.equal(validateRemoteBaseUrl("https://example.org/v1", allow).ok, false);
    assert.equal(validateRemoteBaseUrl("https://evil-example.org/v1", allow).ok, false);
    assert.equal(validateRemoteBaseUrl("https://api.together.xyz/v1", allow).ok, false);
    assert.equal(parseHostAllowList(""), null);
  });
});

describe("resolveProvider", () => {
  it("ignores a client-supplied baseUrl for Ollama and uses the server's", () => {
    const policy = readAiPolicy({ SHIPCHECK_ENABLE_OLLAMA: "1", SHIPCHECK_OLLAMA_URL: "http://127.0.0.1:11434/" });
    const r = resolveProvider({ provider: "ollama", model: "coder:7b", baseUrl: "http://169.254.169.254/latest" }, policy);
    assert.equal(r.url, "http://127.0.0.1:11434/api/chat");
  });

  it("refuses Ollama unless the server enables it", () => {
    assert.throws(() => resolveProvider({ provider: "ollama", model: "m" }, readAiPolicy({})), (e: AiError) => e.code === "provider_not_allowed");
    assert.equal(readAiPolicy({ SHIPCHECK_ALLOW_LOCAL: "1" }).ollama.enabled, true);
    assert.equal(readAiPolicy({ SHIPCHECK_ENABLE_OLLAMA: "1" }).ollama.enabled, true);
    assert.equal(readAiPolicy({ SHIPCHECK_ENABLE_OLLAMA: "true" }).ollama.enabled, false);
  });

  it("drops credentials from an operator Ollama URL and falls back on junk", () => {
    assert.equal(readAiPolicy({ SHIPCHECK_OLLAMA_URL: "http://u:p@10.0.0.2:11434" }).ollama.baseUrl, "http://127.0.0.1:11434");
    assert.equal(readAiPolicy({ SHIPCHECK_OLLAMA_URL: "gopher://x" }).ollama.baseUrl, "http://127.0.0.1:11434");
    assert.equal(readAiPolicy({ SHIPCHECK_OLLAMA_URL: "http://gpu-box:11434" }).ollama.baseUrl, "http://gpu-box:11434");
  });

  it("uses a fixed Anthropic URL whatever the client sends", () => {
    const r = resolveProvider({ provider: "anthropic", model: "some-model", apiKey: FAKE_KEY, baseUrl: "https://evil.example.com" }, readAiPolicy({}));
    assert.equal(r.url, "https://api.anthropic.com/v1/messages");
  });

  it("validates openai-compatible base URLs and requires key and model", () => {
    const p = readAiPolicy({});
    assert.throws(() => resolveProvider({ provider: "openai-compatible", model: "m", apiKey: FAKE_KEY, baseUrl: "https://10.1.2.3/v1" }, p), (e: AiError) => e.code === "provider_not_allowed");
    assert.throws(() => resolveProvider({ provider: "openai-compatible", model: "m", baseUrl: "https://api.example.com/v1" }, p), (e: AiError) => e.code === "bad_request");
    assert.throws(() => resolveProvider({ provider: "openai-compatible", apiKey: FAKE_KEY, baseUrl: "https://api.example.com/v1" }, p), (e: AiError) => e.code === "bad_request");
    assert.throws(() => resolveProvider({ provider: "anthropic", model: "m", apiKey: "has space in it" }, p), (e: AiError) => e.code === "bad_request" && !e.message.includes("space in it"));
    const r = resolveProvider({ provider: "openai-compatible", model: "m", apiKey: FAKE_KEY, baseUrl: "https://api.example.com/v1" }, p);
    assert.equal(r.url, "https://api.example.com/v1/chat/completions");
  });

  it("can turn bring-your-own-key providers off", () => {
    const p = readAiPolicy({ SHIPCHECK_ALLOW_BYO_KEY: "0" });
    assert.throws(() => resolveProvider({ provider: "anthropic", model: "m", apiKey: FAKE_KEY }, p), (e: AiError) => e.code === "provider_not_allowed");
  });
});

describe("connect-time DNS guard", () => {
  const fakeDns = (answers: LookupAddress[]) => (_h: string, _o: unknown, cb: (err: NodeJS.ErrnoException | null, a: LookupAddress[]) => void) => cb(null, answers);

  const run = (answers: LookupAddress[], all: boolean) =>
    new Promise<{ err: (Error & { code?: string }) | null; rest: unknown[] }>((resolve) => {
      const lookup = createSafeLookup(fakeDns(answers)) as unknown as (h: string, o: object, cb: (...a: unknown[]) => void) => void;
      lookup("api.example.com", { all }, (err: unknown, ...rest: unknown[]) => resolve({ err: err as (Error & { code?: string }) | null, rest }));
    });

  it("blocks a public name that resolves to loopback, metadata or private addresses (DNS rebinding)", async () => {
    for (const address of ["127.0.0.1", "169.254.169.254", "10.0.0.7", "::1", "::ffff:192.168.0.1"]) {
      const { err } = await run([{ address, family: address.includes(":") ? 6 : 4 }], false);
      assert.equal(err?.code, BLOCKED_CODE, address);
    }
  });

  it("blocks when any one of several answers is private", async () => {
    const { err } = await run([{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.1", family: 4 }], true);
    assert.equal(err?.code, BLOCKED_CODE);
  });

  it("passes public answers through in both callback shapes", async () => {
    const one = await run([{ address: "93.184.216.34", family: 4 }], false);
    assert.equal(one.err, null);
    assert.deepEqual(one.rest, ["93.184.216.34", 4]);
    const all = await run([{ address: "93.184.216.34", family: 4 }], true);
    assert.deepEqual(all.rest, [[{ address: "93.184.216.34", family: 4 }]]);
  });

  it("the real transport refuses to connect to a name that resolves to loopback", async () => {
    await assert.rejects(
      requestJson(httpsGuardedFetch, "https://localhost/v1/chat/completions", { providerName: "The provider", timeoutMs: 5000, maxBytes: 1000, body: {} }),
      (e: AiError) => e.code === "provider_not_allowed",
    );
  });
});

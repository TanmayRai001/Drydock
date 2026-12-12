/**
 * Review 2: SSRF bypass attempts against the AI layer's client-supplied base URL, beyond the
 * cases in tests/llm/net.test.ts: zero addresses, IDN and full-width forms, case, names that
 * resolve to private addresses, DNS rebinding between two connects, and redirects.
 */
import assert from "node:assert/strict";
import type { LookupAddress } from "node:dns";
import { describe, it } from "node:test";
import { AiError } from "../../src/engine/llm/errors";
import { requestJson } from "../../src/engine/llm/http";
import { BLOCKED_CODE, createSafeLookup, validateRemoteBaseUrl } from "../../src/engine/llm/net";

describe("review2: base URL validation bypasses", () => {
  const rejected = [
    "https://0.0.0.0/v1",
    "https://0/v1",
    "https://[::]/v1",
    "https://[0:0:0:0:0:ffff:7f00:1]/v1",
    "https://[::ffff:a9fe:a9fe]/v1",
    "HTTPS://LOCALHOST/v1",
    "https://LocalHost./v1",
    "https://ｌｏｃａｌｈｏｓｔ/v1", // full-width "localhost"
    "https://ⓛⓞⓒⓐⓛⓗⓞⓢⓣ/v1", // circled "localhost"
    "https://１２７．０．０．１/v1", // full-width 127.0.0.1
    "https://127.0.0.1。nip.io./v1",
    "https://api.example.com\t/v1",
    "https://api.example.com%2f@127.0.0.1/v1",
    "https://api.example.com\\@127.0.0.1/v1",
    "https://metadata.google.internal./v1",
    "https://kubernetes.default.svc.cluster.local/v1",
  ];
  for (const url of rejected) {
    it(`rejects ${JSON.stringify(url)}`, () => assert.equal(validateRemoteBaseUrl(url, null).ok, false));
  }

  it("names that look public pass validation; the connect-time guard is what stops them", () => {
    // nip.io-style names and punycode are ordinary DNS names to the parser.
    assert.equal(validateRemoteBaseUrl("https://127.0.0.1.nip.io/v1", null).ok, true);
    assert.equal(validateRemoteBaseUrl("https://xn--80ak6aa92e.com/v1", null).ok, true);
  });
});

describe("review2: connect-time guard", () => {
  type Cb = (err: NodeJS.ErrnoException | null, a: LookupAddress[]) => void;
  const lookupWith = (resolver: (h: string, o: unknown, cb: Cb) => void) =>
    createSafeLookup(resolver) as unknown as (h: string, o: object, cb: (...a: unknown[]) => void) => void;
  const once = (lookup: ReturnType<typeof lookupWith>) =>
    new Promise<(Error & { code?: string }) | null>((resolve) => lookup("rebind.example.com", { all: true }, (err: unknown) => resolve(err as Error | null)));

  it("checks every connect: a rebinding answer on the second lookup is blocked", async () => {
    let n = 0;
    const lookup = lookupWith((_h, _o, cb) => cb(null, [{ address: n++ === 0 ? "93.184.216.34" : "127.0.0.1", family: 4 }]));
    assert.equal(await once(lookup), null);
    assert.equal((await once(lookup))?.code, BLOCKED_CODE);
  });

  it("blocks NAT64, 6to4, Teredo, IPv4-mapped and zero answers", async () => {
    for (const address of ["64:ff9b::7f00:1", "2002:a9fe:a9fe::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "::ffff:10.0.0.1", "0.0.0.0", "::"]) {
      const lookup = lookupWith((_h, _o, cb) => cb(null, [{ address, family: address.includes(":") ? 6 : 4 }]));
      assert.equal((await once(lookup))?.code, BLOCKED_CODE, address);
    }
  });

  it("blocks an empty answer list", async () => {
    const lookup = lookupWith((_h, _o, cb) => cb(null, []));
    assert.equal((await once(lookup))?.code, BLOCKED_CODE);
  });
});

describe("review2: redirects are never followed", () => {
  it("a 30x answer is an error, and the target is never requested", async () => {
    const urls: string[] = [];
    const fetchFn = async (url: string) => {
      urls.push(url);
      return new Response("", { status: 307, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
    };
    await assert.rejects(
      requestJson(fetchFn, "https://api.example.com/v1/chat/completions", { providerName: "The provider", timeoutMs: 2000, maxBytes: 1000, body: {} }),
      (e: AiError) => e.code === "provider_error" && /redirect/.test(e.message),
    );
    assert.deepEqual(urls, ["https://api.example.com/v1/chat/completions"]);
  });
});

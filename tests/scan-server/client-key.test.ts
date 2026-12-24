/** Who a request is counted against when a proxy states the visitor's address in its own header. */
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { clientKey } from "../../src/server/scan/client-key";

afterEach(() => {
  delete process.env.DRYDOCK_CLIENT_IP_HEADER;
  delete process.env.DRYDOCK_PROXY_HOPS;
});

const headers = (h: Record<string, string>) => new Headers(h);

it("reads only the trusted header, whatever the client puts in X-Forwarded-For", () => {
  process.env.DRYDOCK_CLIENT_IP_HEADER = "cf-connecting-ip";
  process.env.DRYDOCK_PROXY_HOPS = "1";
  assert.equal(clientKey(headers({ "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "1.2.3.4, 10.0.0.1" })), "203.0.113.7");
});

it("shares one bucket when the trusted header is missing or not an address", () => {
  process.env.DRYDOCK_CLIENT_IP_HEADER = "cf-connecting-ip";
  assert.equal(clientKey(headers({ "x-forwarded-for": "1.2.3.4", "x-real-ip": "1.2.3.4" })), "unknown");
  assert.equal(clientKey(headers({ "cf-connecting-ip": "nonsense" })), "unknown");
  process.env.DRYDOCK_CLIENT_IP_HEADER = "bad header name";
  assert.equal(clientKey(headers({ "x-forwarded-for": "1.2.3.4" })), "unknown");
});

it("changes nothing when unset", () => {
  assert.equal(clientKey(headers({ "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "1.2.3.4" })), "1.2.3.4");
});

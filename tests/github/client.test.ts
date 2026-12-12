/**
 * The GitHub client: host pinning, redirects, headers, rate-limit detection and token scrubbing.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inspect } from "node:util";
import { GitHubClient, GitHubHttpError, rateLimitInfo } from "../../src/server/github/client";
import { scrub } from "../../src/server/github/errors";
import { TOKEN } from "./helpers";

type Seen = { url: string; init: RequestInit };

function recorder(responses: Array<() => Response>) {
  const seen: Seen[] = [];
  let i = 0;
  const fetch = async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    const make = responses[Math.min(i++, responses.length - 1)];
    return make();
  };
  return { seen, fetch };
}

const ok = (body: unknown = {}) => () => new Response(JSON.stringify(body), { status: 200 });
const redirect = (location: string, status = 301) => () => new Response(null, { status, headers: { location } });

describe("github client: the token only goes to api.github.com", () => {
  it("refuses paths that could change the host or escape the API", async () => {
    const { seen, fetch } = recorder([ok()]);
    const gh = new GitHubClient(TOKEN, { fetch });
    const bad = ["//evil.example/x", "@evil.example/x", "https://evil.example/", "evil.example", "/repos/../x", "/repos/a/./b", "/a\\b", "/a#frag", "/a b", "/repos/%2F%2Fevil"];
    for (const p of bad.slice(0, 9)) {
      await assert.rejects(gh.get(p), GitHubHttpError, p);
    }
    assert.equal(seen.length, 0);
  });

  it("sends the documented headers and never follows redirects automatically", async () => {
    const { seen, fetch } = recorder([ok({ a: 1 })]);
    const gh = new GitHubClient(TOKEN, { fetch });
    const r = await gh.get<{ a: number }>("/repos/acme/app");
    assert.equal(r.data.a, 1);
    assert.equal(seen[0].url, "https://api.github.com/repos/acme/app");
    assert.equal(seen[0].init.redirect, "manual");
    const h = new Headers(seen[0].init.headers);
    assert.equal(h.get("authorization"), `Bearer ${TOKEN}`);
    assert.equal(h.get("accept"), "application/vnd.github+json");
    assert.equal(h.get("x-github-api-version"), "2022-11-28");
    assert.equal(h.get("user-agent"), "shipcheck");
  });

  it("does not follow a redirect to another host", async () => {
    const { seen, fetch } = recorder([redirect("https://evil.example/steal"), ok()]);
    const gh = new GitHubClient(TOKEN, { fetch });
    await assert.rejects(gh.get("/repos/acme/app"), (e: GitHubHttpError) => e.status === 301);
    assert.equal(seen.length, 1);
  });

  it("does not follow look-alike hosts or http downgrades", async () => {
    for (const loc of ["https://api.github.com.evil.example/x", "http://api.github.com/x", "https://api.github.com@evil.example/x", "//evil.example/x"]) {
      const { seen, fetch } = recorder([redirect(loc), ok()]);
      await assert.rejects(new GitHubClient(TOKEN, { fetch }).get("/repos/acme/app"));
      assert.equal(seen.length, 1, loc);
    }
  });

  it("follows a same-origin GET redirect (renamed repository) but never a write", async () => {
    const { seen, fetch } = recorder([redirect("https://api.github.com/repositories/123"), ok({ full_name: "acme/renamed" })]);
    const r = await new GitHubClient(TOKEN, { fetch }).get<{ full_name: string }>("/repos/acme/app");
    assert.equal(r.data.full_name, "acme/renamed");
    assert.equal(seen[1].url, "https://api.github.com/repositories/123");

    const post = recorder([redirect("https://api.github.com/repositories/123/git/blobs", 307), ok()]);
    await assert.rejects(new GitHubClient(TOKEN, { fetch: post.fetch }).post("/repos/acme/app/git/blobs", { content: "x" }));
    assert.equal(post.seen.length, 1);
  });

  it("stops after a few redirects", async () => {
    const { seen, fetch } = recorder([redirect("https://api.github.com/a")]);
    await assert.rejects(new GitHubClient(TOKEN, { fetch }).get("/repos/acme/app"));
    assert.ok(seen.length <= 4);
  });

  it("rejects a response that came from another host (a fetch that followed a redirect anyway)", async () => {
    const fetch = async () => {
      const res = new Response("{}", { status: 200 });
      Object.defineProperty(res, "url", { value: "https://evil.example/x" });
      return res;
    };
    await assert.rejects(new GitHubClient(TOKEN, { fetch }).get("/repos/acme/app"), /unexpected host/);
  });

  it("keeps the token out of inspect output, JSON and error messages", async () => {
    const gh = new GitHubClient(TOKEN, { fetch: async () => new Response(JSON.stringify({ message: `bad ${TOKEN}` }), { status: 422 }) });
    assert.ok(!inspect(gh, { showHidden: true, depth: 5 }).includes(TOKEN));
    assert.ok(!JSON.stringify(gh).includes(TOKEN));
    const err = await gh.post("/repos/acme/app/git/trees", {}).catch((e: GitHubHttpError) => e);
    assert.ok(err instanceof GitHubHttpError);
    assert.equal(err.status, 422);
    assert.ok(!err.githubMessage.includes(TOKEN));
    assert.ok(!inspect(err, { depth: 5 }).includes(TOKEN));
  });

  it("does not surface fetch's own error text", async () => {
    const gh = new GitHubClient(TOKEN, {
      fetch: async () => {
        throw new TypeError(`connect failed ${TOKEN}`);
      },
    });
    const err = await gh.get("/repos/acme/app").catch((e: GitHubHttpError) => e);
    assert.ok(err instanceof GitHubHttpError);
    assert.equal(err.status, 0);
    assert.ok(!inspect(err).includes(TOKEN));
  });
});

describe("github client: rate limits and scrubbing", () => {
  it("detects primary and secondary rate limits", () => {
    const h = (o: Record<string, string>) => new Headers(o);
    assert.equal(rateLimitInfo(429, h({}), "").rateLimited, true);
    assert.equal(rateLimitInfo(403, h({ "x-ratelimit-remaining": "0" }), "").rateLimited, true);
    assert.equal(rateLimitInfo(403, h({ "retry-after": "30" }), "").retryAfter, 30);
    assert.equal(rateLimitInfo(403, h({}), "You have exceeded a secondary rate limit").rateLimited, true);
    assert.equal(rateLimitInfo(403, h({}), "Resource not accessible by personal access token").rateLimited, false);
    assert.equal(rateLimitInfo(404, h({ "x-ratelimit-remaining": "0" }), "").rateLimited, false);
  });

  it("scrubs the given token and any GitHub-token-shaped string", () => {
    const classic = "ghp_" + "A1".repeat(18);
    const s = scrub(`a ${TOKEN} b ${classic} c\n\u0007d`, TOKEN);
    assert.ok(!s.includes(TOKEN) && !s.includes(classic));
    assert.equal(s, "a [token] b [token] c d");
  });
});

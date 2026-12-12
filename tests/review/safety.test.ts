/**
 * Review regression tests: git isolation, URL parsing, link building, Markdown export and
 * API hardening.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import nextConfig from "../../next.config";
import { POST } from "../../src/app/api/scan/route";
import { commitUrl } from "../../src/components/scan/lib";
import { buildMarkdown } from "../../src/components/scan/markdown";
import { runGit, SAFE_GIT_CONFIG } from "../../src/engine/fetch";
import { parseGitHubUrl } from "../../src/engine/github-url";
import type { Finding, ScanResult } from "../../src/engine/types";
import { normalizeGitHubUrl } from "../../src/server/scan/target";
import { validateTarget } from "../../src/server/scan/validate-target";

describe("review: git never sees the host's credentials or config", () => {
  it("passes flags that disable credential helpers, extra headers and non-https protocols", () => {
    const flags = SAFE_GIT_CONFIG.filter((_, i) => SAFE_GIT_CONFIG[i - 1] === "-c");
    for (const f of ["credential.helper=", "http.extraHeader=", "protocol.allow=never", "protocol.https.allow=always", "core.symlinks=false"]) {
      assert.ok(flags.includes(f), `missing -c ${f}`);
    }
  });

  it("ignores the global git config (insteadOf rewrites, helpers) and drops secrets from the environment", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "shipcheck-home-"));
    writeFileSync(path.join(home, ".gitconfig"), '[url "ssh://git@github.com/"]\n\tinsteadOf = https://github.com/\n[credential]\n\thelper = store\n');
    const saved = { HOME: process.env.HOME, XDG: process.env.XDG_CONFIG_HOME, TOKEN: process.env.SHIPCHECK_REVIEW_FAKE_TOKEN };
    process.env.HOME = home;
    delete process.env.XDG_CONFIG_HOME;
    process.env.SHIPCHECK_REVIEW_FAKE_TOKEN = "not-for-git";
    try {
      const global = await runGit(["config", "--global", "--list"]);
      assert.ok(!/insteadof|helper = store|helper=store/i.test(global.stdout), global.stdout);
      // An alias defined on our own command line prints the environment git runs with.
      const env = await runGit(["-c", "alias.showenv=!env", "showenv"]);
      assert.equal(env.code, 0, env.stderr);
      assert.ok(!env.stdout.includes("SHIPCHECK_REVIEW_FAKE_TOKEN"), "unrelated variables are not passed to git");
      assert.ok(env.stdout.includes("GIT_CONFIG_GLOBAL="), "global config is pointed at the null device");
    } finally {
      process.env.HOME = saved.HOME;
      if (saved.XDG !== undefined) process.env.XDG_CONFIG_HOME = saved.XDG;
      if (saved.TOKEN === undefined) delete process.env.SHIPCHECK_REVIEW_FAKE_TOKEN;
      else process.env.SHIPCHECK_REVIEW_FAKE_TOKEN = saved.TOKEN;
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("review: one GitHub URL parser for the form, the API and the engine", () => {
  it("friendly forms normalise to the same canonical URL the engine accepts", () => {
    const cases: [string, string][] = [
      ["owner/repo", "https://github.com/owner/repo"],
      ["github.com/owner/repo", "https://github.com/owner/repo"],
      ["www.github.com/owner/repo/", "https://github.com/owner/repo"],
      ["http://github.com/owner/repo.git", "https://github.com/owner/repo"],
      ["https://github.com/owner/repo/tree/feature/x", "https://github.com/owner/repo"],
      ["https://github.com/owner/.github", "https://github.com/owner/.github"],
    ];
    for (const [input, want] of cases) {
      assert.equal(normalizeGitHubUrl(input), want, input);
      const v = validateTarget(input, false);
      assert.ok(v.ok && v.target === want, `${input}: ${JSON.stringify(v)}`);
    }
  });

  it("rejects what the engine rejects, including bypass attempts", () => {
    const bad = [
      "https://github.com@evil.com/o/r",
      "https://github.com.evil.com/o/r",
      "https://evil.com/github.com/o/r",
      "https://github.com/owner-/repo",
      "https://github.com/o--x/repo",
      "https://github.com/o/r%2F..",
      "https://github.com\\@evil.com/o/r",
      "https://ｇithub.com/o/r",
      "https://github.com/o/r/blob/main/a.js",
      "https://github.com/o/r/tree/../../x",
      "javascript:alert(1)",
      "-o/repo",
      "--upload-pack=touch/x",
    ];
    for (const input of bad) {
      assert.equal(normalizeGitHubUrl(input), null, input);
      assert.equal(validateTarget(input, false).ok, false, input);
    }
  });

  it("a repository name starting with '-' can only ever be a path segment of the https URL", () => {
    const r = parseGitHubUrl("https://github.com/owner/-repo");
    // Allowed by GitHub's naming rules; safe because cloneRepo puts the URL after "--" and the
    // value always starts with https://, so git can never read it as an option.
    assert.ok(r.ok && r.cloneUrl === "https://github.com/owner/-repo.git");
  });
});

describe("review: links and exports built from scan data", () => {
  it("builds a commit link only from a canonical GitHub URL and a hex sha", () => {
    const sha = "a".repeat(40);
    assert.equal(commitUrl({ target: "https://github.com/o/r", commit: sha }), `https://github.com/o/r/tree/${sha}`);
    assert.equal(commitUrl({ target: "https://github.com/o/r/../../evil", commit: sha }), null);
    assert.equal(commitUrl({ target: "javascript:alert(1)//https://github.com/o/r", commit: sha }), null);
    assert.equal(commitUrl({ target: "https://github.com.evil.com/o/r", commit: sha }), null);
    assert.equal(commitUrl({ target: "/home/me/project", commit: sha }), null);
    assert.equal(commitUrl({ target: "https://github.com/o/r", commit: "main?x=<script>" }), null);
  });

  it("Markdown export keeps repository-controlled text inside code spans", () => {
    const evilFile = "src/a`](https://evil.example/x)`.js";
    const f: Finding = {
      id: "x1", ruleId: "inject.sql", severity: "high", title: "SQL [click](https://evil.example)", file: evilFile, line: 3,
      snippet: [{ n: 3, text: "``` not a fence", hit: true }], evidence: "db.query(`x` + y)", inTestCode: false, confidence: "high",
      flow: [{ kind: "source", label: "req.query.id", line: 3, code: "a ``` b" }],
    };
    const result: ScanResult = {
      target: "https://github.com/o/r", score: 88, grade: "B", deductions: [], counts: { critical: 0, high: 1, medium: 0, low: 0 },
      topIds: ["x1"], findings: [f], stats: { filesScanned: 1, filesSkipped: 0, commitsScanned: 0, durationMs: 5, truncated: false }, notes: [],
    };
    const md = buildMarkdown(result);
    // The file name appears only inside a code span whose fence is longer than any run inside it.
    const lines = md.split("\n").filter((l) => l.includes("evil.example/x"));
    assert.ok(lines.length >= 2, "file name appears in the fix-first list and the finding");
    for (const line of lines) assert.ok(line.includes("``" + evilFile + ":3``"), `unsafe line: ${line}`);
    assert.ok(!md.includes("[click](https://evil.example)"), "title link syntax is escaped");
    assert.ok(md.includes("````"), "snippet fence is longer than the ``` inside the code");
  });
});

describe("review: API hardening", () => {
  const post = (body: string, headers: Record<string, string> = {}) =>
    POST(new Request("http://localhost/api/scan", { method: "POST", body, headers: { "content-type": "application/json", ...headers } }));

  it("refuses cross-site, non-JSON, oversized and invalid requests without leaking internals", async () => {
    const cross = await post(JSON.stringify({ target: "o/r" }), { "sec-fetch-site": "cross-site", "x-forwarded-for": "198.51.100.1" });
    assert.equal(cross.status, 403);
    const text = await post("target=o/r", { "content-type": "text/plain", "x-forwarded-for": "198.51.100.2" });
    assert.equal(text.status, 415);
    const big = await post(JSON.stringify({ target: "x".repeat(5000) }), { "x-forwarded-for": "198.51.100.3" });
    assert.equal(big.status, 413);
    const bad = await post(JSON.stringify({ target: "https://github.com@evil.com/o/r" }), { "x-forwarded-for": "198.51.100.4" });
    assert.equal(bad.status, 400);
    const body = await bad.text();
    assert.ok(!/\/(home|tmp|Users)\/|at .*\(|Error:/.test(body), body);
    for (const r of [cross, text, big, bad]) {
      assert.equal(r.headers.get("cache-control"), "no-store");
      assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    }
  });

  it("app-wide security headers forbid framing and lock scripts to this origin", async () => {
    const rules = await nextConfig.headers!();
    const all = rules.find((r) => r.source === "/:path*");
    assert.ok(all, "headers apply to every path");
    const h = new Map(all.headers.map((x) => [x.key.toLowerCase(), x.value]));
    const csp = h.get("content-security-policy") ?? "";
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /default-src 'self'/);
    assert.equal(h.get("x-frame-options"), "DENY");
    assert.equal(h.get("x-content-type-options"), "nosniff");
    assert.ok(h.get("referrer-policy"));
    assert.ok(h.get("permissions-policy"));
  });
});

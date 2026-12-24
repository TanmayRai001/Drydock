/**
 * Review 3: regular expressions that a hostile repository could drive into catastrophic
 * backtracking. Each one runs synchronously, so while it runs the event loop is blocked and the
 * scan API's timeout cannot fire. Times measured before the fix are in docs/REVIEW.md (round 3).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyzeCode } from "../../src/engine/detectors/code";
import { findSecrets } from "../../src/engine/detectors/secrets";
import { attachFixesAsync, MAX_PATCH_TEXT_BYTES } from "../../src/engine/fix";
import { FIX_PR_LIMITS } from "../../src/server/github/protocol";
import { fake, HEX, src, tempTree } from "../engine/helpers";
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { scanDirectory } from "../../src/engine/scan";

function timed<T>(fn: () => T): { value: T; ms: number } {
  const start = Date.now();
  const value = fn();
  return { value, ms: Date.now() - start };
}

async function timedAsync<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const start = Date.now();
  const value = await fn();
  return { value, ms: Date.now() - start };
}

describe("review3: the Twilio auth token pattern is linear", () => {
  it("one long word of 'twilioauth' (8 KB was 0.6 s; 64 KB took minutes)", () => {
    const { ms } = timed(() => findSecrets("twilioauth".repeat(51_200), { generic: true, bareAssignments: true }));
    assert.ok(ms < 1500, `took ${ms} ms`);
  });

  it("one long word of 'twilio' (quadratic before: 64 KB in 0.2 s, 512 KB in ~13 s)", () => {
    const { ms } = timed(() => findSecrets("twilio".repeat(87_000), { generic: true, bareAssignments: true }));
    assert.ok(ms < 1500, `took ${ms} ms`);
  });

  it("still finds Twilio auth tokens, including prefixed names", () => {
    const token = fake(32, HEX, 31);
    for (const line of [`TWILIO_AUTH_TOKEN=${token}`, `const twilioAuthToken = "${token}";`, `MY_TWILIO_AUTH_TOKEN: '${token}'`]) {
      const found = findSecrets(line).filter((m) => m.provider === "twilio-auth-token");
      assert.equal(found.length, 1, line);
      assert.equal(found[0].value, token);
    }
  });
});

describe("review3: fix templates don't run backtracking regexes over the whole file", () => {
  it("xss.reflected: 'import escape' lines with no semicolon (22 KB was 5.7 s, cubic)", async () => {
    const file = src(
      "src/a.js",
      'const express = require("express");\nconst app = express();\napp.get("/", (req, res) => {\n  res.send("<p>" + req.query.q + "</p>");\n});\n' +
        "// import escape import escape import escape\n".repeat(2000),
    );
    const { findings } = analyzeCode([file]);
    assert.equal(findings.filter((f) => f.ruleId === "xss.reflected").length, 1);
    const { value, ms } = await timedAsync(() => attachFixesAsync([file], findings));
    assert.ok(ms < 1500, `took ${ms} ms`);
    // The name in a comment is not a helper: the patch adds its own.
    const patch = value.findings[0].patch;
    assert.ok(patch, "a patch is still produced");
    assert.match(patch.after, /function escapeHtml\(value\)/);
  });

  it("xss.reflected reuses a top-level escape helper (import, require or function), not one in a string", async () => {
    const handler = 'app.get("/", (req, res) => {\n  res.send("<p>" + req.query.q + "</p>");\n});\n';
    const cases: [string, string][] = [
      ['import escapeHtml from "escape-html";\n', "escapeHtml"],
      ['const { htmlEscape } = require("./util");\n', "htmlEscape"],
      ["export function escapeHTML(s) { return s; }\n", "escapeHTML"],
    ];
    for (const [head, name] of cases) {
      const file = src("src/a.js", head + handler);
      const { findings } = analyzeCode([file]);
      const run = await attachFixesAsync([file], findings);
      const patch = run.findings.find((f) => f.ruleId === "xss.reflected")?.patch;
      assert.ok(patch, head);
      assert.match(patch.after, new RegExp(`${name}\\(req\\.query\\.q\\)`), head);
      assert.doesNotMatch(patch.after, /function escapeHtml/, head);
    }
    const inString = src("src/b.js", 'const doc = "const escapeHtml = require(x)";\n' + handler);
    const run = await attachFixesAsync([inString], analyzeCode([inString]).findings);
    const patch = run.findings.find((f) => f.ruleId === "xss.reflected")?.patch;
    assert.ok(patch);
    assert.match(patch.after, /function escapeHtml2?\(value\)/);
  });

  it("xss.dangerous-html: a file of blank lines (60,000 newlines was 1.7 s; 290,000 about 40 s)", async () => {
    const file = src("src/b.js", "export function f(el) {\n  el.innerHTML = location.hash;\n}\n" + "\n".repeat(290_000));
    const { findings } = analyzeCode([file]);
    assert.equal(findings.filter((f) => f.ruleId === "xss.dangerous-html").length, 1);
    const { ms } = await timedAsync(() => attachFixesAsync([file], findings));
    assert.ok(ms < 3000, `took ${ms} ms`);
  });

  it('xss.dangerous-html still treats a "use client" directive as client code', async () => {
    const body = 'export function F({ html }) {\n  return <div dangerouslySetInnerHTML={{ __html: location.hash }} />;\n}\n';
    const client = src("app/page.tsx", '"use client";\n' + body);
    const server = src("app/page.tsx", body);
    const pkg = src("package.json", JSON.stringify({ dependencies: { react: "19" } }), "config");
    const modFor = async (f: typeof client) => {
      const run = await attachFixesAsync([f, pkg], analyzeCode([f]).findings);
      return run.findings.find((x) => x.ruleId === "xss.dangerous-html")?.patch?.after ?? "";
    };
    assert.match(await modFor(client), /from "dompurify"/);
    assert.match(await modFor(server), /from "isomorphic-dompurify"/);
  });
});

describe("review3: patch size is bounded", () => {
  it("no template patch carries more than Fix PR accepts (a 300 KB file gave ~1 MB of JSON per patch)", async () => {
    const long = (i: number) => `  + "${String(i).padEnd(2400, "x")}"`;
    const body =
      'const { Pool } = require("pg");\nconst pool = new Pool();\n' +
      `app.get("/r", async (req, res) => {\n  await pool.query("SELECT * FROM t WHERE id = " + req.query.id\n${Array.from({ length: 110 }, (_, i) => long(i)).join("\n")}\n  );\n});\n` +
      "// pad\n".repeat(6000);
    const file = src("src/r.js", body);
    const { findings } = analyzeCode([file]);
    assert.equal(findings.filter((f) => f.ruleId === "inject.sql").length, 1);
    const run = await attachFixesAsync([file], findings);
    assert.equal(run.findings[0].patch, undefined);
    assert.ok(JSON.stringify(run.findings).length < 100_000);
    assert.equal(MAX_PATCH_TEXT_BYTES, FIX_PR_LIMITS.maxPatchTextBytes);
  });
});

describe("review3: the history hunt is not quadratic in the number of old keys", () => {
  it("a deleted file of 8,000 AWS key ids (was 136 s with the event loop blocked throughout)", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 20; i++) files[`src/f${i}.js`] = `export const v${i} = ${JSON.stringify("x".repeat(100))};\n`.repeat(1000);
    const t = tempTree(files);
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@invalid", "-c", "commit.gpgsign=false", ...a], { cwd: t.dir });
    let maxLag = 0;
    let last = Date.now();
    const iv = setInterval(() => {
      const now = Date.now();
      maxLag = Math.max(maxLag, now - last - 20);
      last = now;
    }, 20);
    try {
      git("init", "-q");
      const keys = Array.from({ length: 8000 }, (_, i) => "AK" + "IA" + fake(16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", i + 10));
      writeFileSync(path.join(t.dir, "keys.txt"), keys.join("\n") + "\n");
      git("add", "-A");
      git("commit", "-q", "-m", "add");
      rmSync(path.join(t.dir, "keys.txt"));
      git("add", "-A");
      git("commit", "-q", "-m", "remove");
      last = Date.now();
      const { value, ms } = await timedAsync(() => scanDirectory(t.dir));
      assert.ok(ms < 10_000, `took ${ms} ms`);
      // Wide enough for a slow Windows CI machine (3041 ms seen); the bug this guards against was 136 s.
      assert.ok(maxLag < 6000, `event loop blocked for ${maxLag} ms`);
      const hist = value.findings.filter((f) => f.ruleId === "secret.history");
      assert.equal(hist.length, 25, "at most 25 history findings per file per commit");
      assert.ok(!JSON.stringify(value).includes(keys[0]));
    } finally {
      clearInterval(iv);
      t.cleanup();
    }
  });
});

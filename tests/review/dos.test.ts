/**
 * Review regression tests: hostile repositories must not be able to stall the scanner.
 *
 * Each case was measured before the fix (numbers in docs/REVIEW.md): a single file could
 * block the Node event loop for tens of seconds, during which the API's scan timeout cannot
 * even fire. The limits below are generous (CI machines are slow) but far under the old times.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyzeCode, analyzeCodeAsync } from "../../src/engine/detectors/code";
import { MAX_FINDINGS_PER_RULE_PER_FILE } from "../../src/engine/detectors/code/model";
import { findSecrets } from "../../src/engine/detectors/secrets";
import { MAX_LISTED_FINDINGS, scanDirectory } from "../../src/engine/scan";
import { src, tempTree } from "../engine/helpers";

function timed<T>(fn: () => T): { value: T; ms: number } {
  const start = Date.now();
  const value = fn();
  return { value, ms: Date.now() - start };
}

const code = (content: string, path = "src/server.js") => src(path, content);

describe("review: secret patterns are linear on adversarial input", () => {
  it("a 512 KB run of JWT-looking prefixes (was ~60 s)", () => {
    const { ms } = timed(() => findSecrets("-eyJ".repeat(128_000), { generic: true, bareAssignments: true }));
    assert.ok(ms < 1500, `took ${ms} ms`);
  });

  it("still finds a real service_role JWT after the change", () => {
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const jwt = b64({ alg: "HS256", typ: "JWT" }) + "." + b64({ role: "service_role", iss: "supabase" }) + "." + "Qm9".repeat(10);
    const found = findSecrets(`const key = "${jwt}";`);
    assert.equal(found.filter((m) => m.provider === "supabase-service-role").length, 1);
  });

  it("thousands of AWS key ids on one huge line (window is bounded)", () => {
    const text = ("AK" + "IA" + "B1C2D3E4F5G6H7J8 ").repeat(10_000) + "x/".repeat(170_000);
    const { ms } = timed(() => findSecrets(text));
    assert.ok(ms < 3000, `took ${ms} ms`);
  });
});

describe("review: the code detector has bounded cost per file", () => {
  it("string shapes that double every line (was 35 s for 17 lines)", () => {
    let body = `app.get("/", (req, res) => {\n  let s0 = "SELECT * FROM t WHERE id = " + req.query.id;\n`;
    for (let i = 1; i <= 40; i++) body += `  let s${i} = s${i - 1} + s${i - 1};\n`;
    body += `  db.query(s40);\n});\n`;
    const { value, ms } = timed(() => analyzeCode([code(body)]));
    assert.ok(ms < 2000, `took ${ms} ms`);
    assert.ok(value.findings.some((f) => f.ruleId === "inject.sql"), "the injection is still reported");
  });

  it("a long SQL-keyword literal (was 5 s: quadratic keyword regex)", () => {
    const lit = "where \\\n".repeat(36_000);
    const body = `app.get("/", (req, res) => { db.query("${lit}" + req.query.id) });`;
    const { ms } = timed(() => analyzeCode([code(body)]));
    assert.ok(ms < 2000, `took ${ms} ms`);
  });

  it("thousands of sinks in one handler: function text is scanned once, findings are capped", () => {
    const body = `app.get("/", (req, res) => {\n${'  res.send("<p>" + req.query.a);\n'.repeat(9000)}});\n`;
    const { value, ms } = timed(() => analyzeCode([code(body)]));
    assert.ok(ms < 3000, `took ${ms} ms`);
    assert.equal(value.findings.filter((f) => f.ruleId === "xss.reflected").length, MAX_FINDINGS_PER_RULE_PER_FILE);
  });

  it("stops starting new files once the time budget is spent, and says so", async () => {
    const files = Array.from({ length: 5 }, (_, i) => code(`app.get("/", (req, res) => res.redirect(req.query.u));`, `src/r${i}.js`));
    const { findings, stats } = await analyzeCodeAsync(files, { budgetMs: -1 });
    assert.equal(stats.budgetExceeded, true);
    assert.equal(stats.filesSkipped["time-budget"], 5);
    assert.equal(findings.length, 0);
  });
});

describe("review: results stay a bounded size", () => {
  it(`lists at most ${MAX_LISTED_FINDINGS} findings, scores all of them, and notes the cut`, async () => {
    const handler = `app.get("/", (req, res) => {\n${'  res.send("<p>" + req.query.a);\n'.repeat(30)}});\n`;
    const files: Record<string, string> = {};
    for (let i = 0; i < 24; i++) files[`src/routes/r${i}.js`] = handler;
    const t = tempTree(files);
    try {
      const r = await scanDirectory(t.dir);
      assert.equal(r.findings.length, MAX_LISTED_FINDINGS);
      assert.equal(r.counts.high, 24 * MAX_FINDINGS_PER_RULE_PER_FILE);
      assert.ok(r.notes.some((n) => n.includes(`${MAX_LISTED_FINDINGS} most important`)), r.notes.join(" | "));
      assert.ok(r.topIds.every((id) => r.findings.some((f) => f.id === id)), "top findings are among the listed ones");
    } finally {
      t.cleanup();
    }
  });
});

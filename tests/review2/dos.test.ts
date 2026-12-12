/**
 * Review 2: patch generation and verification must stay inside their time budget on hostile
 * input, and must not block the event loop for long (the scan API's timeout runs on it).
 *
 * Measured during the review on large generated files (270 KB each, 20 files, 1,200 findings):
 * the fix stage stopped at its 20 s budget, with at most ~1 s between event-loop turns. Caching
 * the unpatched file's findings per file cut the stage from ~20 s to ~15 s for the same work.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { attachFixesAsync } from "../../src/engine/fix";
import { analyzeCode } from "../../src/engine/detectors/code";
import { scanDirectory } from "../../src/engine/scan";
import { src, tempTree } from "../engine/helpers";

function bigFile(handlers: number, padLines: number): string {
  let s = 'const { Pool } = require("pg");\nconst pool = new Pool();\n';
  for (let i = 0; i < handlers; i++) {
    s += `app.get("/r${i}", async (req, res) => {\n  const { rows } = await pool.query(\`SELECT * FROM t WHERE id = \${req.query.id}\`);\n  res.redirect(req.query.next);\n  res.send(eval(req.query.x));\n});\n`;
  }
  return s + "function pad() {\n" + "  const x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => v * 2);\n".repeat(padLines) + "}\n";
}

describe("review2: the fix stage has a bounded cost", () => {
  it("stops generating patches when the budget is spent, and says so", async () => {
    const file = src("src/r.js", bigFile(20, 200));
    const { findings } = analyzeCode([file]);
    assert.ok(findings.length >= 40);
    const run = await attachFixesAsync([file], findings, { budgetMs: -1 });
    assert.equal(run.findings.filter((f) => f.patch).length, 0);
    assert.ok(run.stats.skippedForTime > 0);
    assert.ok(run.notes.some((n) => /time limit/.test(n)), run.notes.join(" | "));
    // Every finding still gets a fix prompt.
    assert.ok(run.findings.every((f) => f.fixPrompt), "prompts are still attached");
  });

  it("a scan of large hostile files keeps the event loop responsive and finishes near its budgets", async () => {
    const files: Record<string, string> = {};
    for (let k = 0; k < 6; k++) files[`src/r${k}.js`] = bigFile(20, 4000);
    const t = tempTree(files);
    let maxLag = 0;
    let last = Date.now();
    const iv = setInterval(() => {
      const now = Date.now();
      maxLag = Math.max(maxLag, now - last - 25);
      last = now;
    }, 25);
    try {
      const started = Date.now();
      const r = await scanDirectory(t.dir, { codeBudgetMs: 3000 });
      const ms = Date.now() - started;
      // code budget 3 s + fix budget min(20 s, 3 s) + parsing and one file's overrun.
      assert.ok(ms < 15_000, `took ${ms} ms`);
      assert.ok(maxLag < 3000, `event loop blocked for ${maxLag} ms`);
      assert.ok(r.findings.length > 0);
    } finally {
      clearInterval(iv);
      t.cleanup();
    }
  });
});

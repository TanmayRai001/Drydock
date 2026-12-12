import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeCode } from "../../src/engine/detectors/code";
import { attachFixes, attachFixesAsync, patchFromReplacement, verifyPatch } from "../../src/engine/fix";
import { file, fixed } from "./helpers";

const SQL = `const { Pool } = require("pg");
const pool = new Pool();
app.get("/u", async (req, res) => {
  const rows = await pool.query("SELECT * FROM users WHERE id = " + req.query.id);
  res.json(rows);
});
`;

function sqlFinding() {
  const f = file(SQL);
  const [finding] = analyzeCode([f]).findings.filter((x) => x.ruleId === "inject.sql");
  assert.ok(finding);
  return { f, finding };
}

test("verify: a correct parameterised rewrite is verified", () => {
  const { f, finding } = sqlFinding();
  const v = verifyPatch(f, SQL.replace(`"SELECT * FROM users WHERE id = " + req.query.id`, `"SELECT * FROM users WHERE id = $1", [req.query.id]`), finding);
  assert.deepEqual({ ...v, note: undefined }, { parses: true, findingGone: true, newFindings: 0, verified: true, note: undefined });
});

test("verify: a patch that still concatenates is rejected", () => {
  const { f, finding } = sqlFinding();
  // Moves the concatenation into a variable: the rule still traces it.
  const bad = SQL.replace(
    `  const rows = await pool.query("SELECT * FROM users WHERE id = " + req.query.id);`,
    `  const sql = "SELECT * FROM users WHERE id = '" + req.query.id + "'";\n  const rows = await pool.query(sql);`,
  );
  const v = verifyPatch(f, bad, finding);
  assert.equal(v.parses, true);
  assert.equal(v.findingGone, false);
  assert.equal(v.verified, false);
});

test("verify: a patch that introduces eval is rejected for its new finding", () => {
  const { f, finding } = sqlFinding();
  const bad = SQL.replace(
    `  const rows = await pool.query("SELECT * FROM users WHERE id = " + req.query.id);`,
    `  const rows = await pool.query("SELECT * FROM users WHERE id = $1", [eval(req.query.id)]);`,
  );
  const v = verifyPatch(f, bad, finding);
  assert.equal(v.findingGone, true);
  assert.equal(v.newFindings, 1);
  assert.equal(v.verified, false);
  assert.match(v.note ?? "", /introduced 1 new finding/);
});

test("verify: a patch that breaks the syntax is rejected", () => {
  const { f, finding } = sqlFinding();
  const v = verifyPatch(f, SQL.replace(`[req.query.id]`, "").replace(`" + req.query.id);`, `", [req.query.id);`), finding);
  assert.equal(v.parses, false);
  assert.equal(v.verified, false);
});

test("verify: deleting the vulnerable line elsewhere does not hide other findings (line shifts are tracked)", () => {
  const code = `const exec = require("child_process").exec;
app.get("/a", (req, res) => {
  exec("ls " + req.query.dir, () => {});
  const x = eval(req.query.x);
  res.send(String(x));
});
`;
  const f = file(code);
  const [cmd] = analyzeCode([f]).findings.filter((x) => x.ruleId === "inject.command");
  // Fix the command but add two lines above the eval: the eval finding moves but is not "new".
  const patched = code.replace(`  exec("ls " + req.query.dir, () => {});`, `  // fixed\n  // safely\n  require("child_process").execFile("ls", [req.query.dir], () => {});`);
  const v = verifyPatch(f, patched, cmd);
  assert.equal(v.findingGone, true);
  assert.equal(v.newFindings, 0);
  assert.equal(v.verified, true);
});

test("patchFromReplacement: verifies an AI rewrite of the context region alone", () => {
  const [finding] = fixed(SQL, "inject.sql");
  assert.ok(finding.context);
  const ctx = finding.context;
  assert.equal(ctx.startLine, 3);
  const good = ctx.code.replace(`"SELECT * FROM users WHERE id = " + req.query.id`, `"SELECT * FROM users WHERE id = $1", [req.query.id]`);
  // The client sends the finding back without a patch.
  const p = patchFromReplacement({ ...finding, patch: undefined }, good, "ai");
  assert.ok(p);
  assert.equal(p.source, "ai");
  assert.equal(p.findingId, finding.id);
  assert.equal(p.file, "src/server.js");
  assert.equal(p.startLine, ctx.startLine);
  assert.equal(p.endLine, ctx.endLine);
  assert.equal(p.before, ctx.code);
  assert.equal(p.verification.verified, true);
  assert.match(p.verification.note ?? "", /function region only/);
  assert.match(p.diff, /^--- a\/src\/server\.js\n\+\+\+ b\/src\/server\.js\n@@ -3,4 \+3,4 @@\n app\.get/);

  const bad = patchFromReplacement(finding, ctx.code.replace("pool.query(", "pool.query(eval(req.query.x) + "), "ai");
  assert.ok(bad);
  assert.equal(bad.verification.verified, false);

  const fenced = patchFromReplacement(finding, "```js\n" + good + "\n```\n", "ai");
  assert.equal(fenced?.after, good);
  assert.equal(patchFromReplacement({ ...finding, context: undefined }, good, "ai"), null);
});

test("attachFixesAsync: past the time budget findings get a prompt but no patch, with a note", async () => {
  const { f, finding } = sqlFinding();
  const run = await attachFixesAsync([f], [finding], { budgetMs: -1 });
  assert.equal(run.findings[0].patch, undefined);
  assert.ok(run.findings[0].fixPrompt);
  assert.ok(run.findings[0].context);
  assert.match(run.notes[0], /time limit/);
  const ok = await attachFixesAsync([f], [finding]);
  assert.equal(ok.findings[0].patch?.verification.verified, true);
  assert.deepEqual(ok.notes, []);
});

test("attachFixes never throws, even for findings pointing at missing or odd files", () => {
  const { finding } = sqlFinding();
  const out = attachFixes([], [{ ...finding, file: "nope.js" }, { ...finding, line: 9999 }]);
  assert.equal(out.length, 2);
  assert.ok(out.every((x) => x.patch === undefined && x.fixPrompt));
});

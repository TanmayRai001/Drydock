/**
 * Context capture, redaction of everything the fix engine emits, and the scan integration.
 * Fake secrets are built at runtime (see ../engine/helpers.ts); none is written literally.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { scanDirectory } from "../../src/engine/scan";
import { ALNUM, fake, make, tempTree } from "../engine/helpers";
import { fixed } from "./helpers";

test("context: the enclosing route handler statement is captured with real line numbers", () => {
  const code = [
    `const { Pool } = require("pg");`,
    `const pool = new Pool();`,
    ``,
    `app.get("/u", async (req, res) => {`,
    `  const id = req.query.id;`,
    `  const rows = await pool.query("SELECT * FROM users WHERE id = " + id);`,
    `  res.json(rows);`,
    `});`,
    ``,
    `app.get("/health", (req, res) => res.send("ok"));`,
  ].join("\n");
  const [f] = fixed(code, "inject.sql");
  assert.deepEqual(f.context, { startLine: 4, endLine: 8, code: code.split("\n").slice(3, 8).join("\n") });
});

test("context: top-level code without a function gets a window of ±15 lines", () => {
  const lines = Array.from({ length: 40 }, (_, i) => `const v${i} = ${i};`);
  lines[19] = `document.body.innerHTML = location.hash;`;
  const [f] = fixed(lines.join("\n"), "xss.dangerous-html", "src/page.js");
  assert.equal(f.context?.startLine, 5);
  assert.equal(f.context?.endLine, 35);
});

test("context: very large functions fall back to a window and stay under ~6 KB", () => {
  const body = Array.from({ length: 400 }, (_, i) => `  const filler${i} = "${"z".repeat(40)}";`);
  body[200] = `  res.redirect(req.query.next);`;
  const code = `app.get("/big", (req, res) => {\n${body.join("\n")}\n});\n`;
  const [f] = fixed(code, "redirect.open");
  assert.ok(f.context);
  assert.ok(f.context.code.length <= 6 * 1024);
  assert.ok(f.context.endLine - f.context.startLine <= 30);
  assert.match(f.context.code, /res\.redirect\(req\.query\.next\)/);
});

test("prompt: says where, what and how to verify, with the rule's constraint", () => {
  const code = `const { Pool } = require("pg");\nconst pool = new Pool();\napp.get("/u", (req, res) => pool.query("SELECT * FROM t WHERE id = " + req.query.id));\n`;
  const [f] = fixed(code, "inject.sql");
  const p = f.fixPrompt ?? "";
  assert.match(p, /^Fix a security issue in src\/server\.js, line 3\./);
  assert.match(p, /User input `req\.query\.id` \(line 3\) reaches/);
  assert.match(p, /parameterised query/);
  assert.match(p, /don't add dependencies unless necessary/);
  assert.match(p, /re-running Shipcheck/);
});

test("redaction: planted fake secrets never appear in context, patch before/after/diff or fix prompt", async () => {
  const s = {
    stripe: make.stripeLive(201),
    github: make.github(202),
    jwt: "jw" + fake(30, ALNUM, 203),
    session: "se" + fake(30, ALNUM, 204),
    openai: make.openai(205),
    aws: make.awsSecret(206),
    plain: "kb" + fake(6, "abcdefghij", 207),
  };
  const server = [
    `const { Pool } = require("pg");`,
    `const jwt = require("jsonwebtoken");`,
    `const session = require("express-session");`,
    `const pool = new Pool();`,
    `const STRIPE = "${s.stripe}";`,
    `app.use(session({ secret: "${s.session}", resave: false }));`,
    `app.get("/u", async (req, res) => {`,
    `  // token ${s.github}`,
    `  const rows = await pool.query("SELECT * FROM users WHERE id = " + req.query.id);`,
    `  const t = jwt.sign({ id: 1 }, "${s.jwt}");`,
    `  const awsSecretKey = "${s.aws}";`,
    `  res.redirect(req.query.next);`,
    `});`,
    `app.post("/x", (req, res) => {`,
    `  const apiKey = "${s.openai}";`,
    `  const password = "${s.plain}";`,
    `  res.redirect(req.body.to);`,
    `});`,
  ].join("\n");
  const t = tempTree({ "src/server.js": server, "package.json": "{}" });
  try {
    const result = await scanDirectory(t.dir);
    // Only the fields the fix engine adds: a low-entropy password is not something the secret
    // detector reports (so the finding snippet may show it), but context and patches mask it.
    const json = JSON.stringify(result.findings.map((f) => ({ context: f.context, patch: f.patch, fixPrompt: f.fixPrompt })));
    const whole = JSON.stringify(result);
    for (const [name, v] of Object.entries(s)) if (name !== "plain") assert.ok(!whole.includes(v), `${name} leaked into the scan result`);
    for (const [name, v] of Object.entries(s)) {
      assert.ok(!json.includes(v), `${name} leaked into a fix field`);
      for (let i = 0; i + 10 <= v.length; i += 3) assert.ok(!json.includes(v.slice(Math.max(4, i), Math.max(4, i) + 10)), `slice of ${name} leaked`);
    }
    const withContext = result.findings.filter((f) => f.context);
    assert.ok(withContext.length >= 4, "fixture should produce findings with context");
    assert.ok(result.findings.every((f) => f.fixPrompt), "every finding has a fix prompt");
    // The SQL patch changes a line with no secret on it, so it is shown (context lines shrink to 0).
    const sql = result.findings.find((f) => f.ruleId === "inject.sql");
    assert.ok(sql?.patch?.verification.verified, "the SQL patch survives redaction checks");
    // Secret findings never carry a patch, and their prompt says rotate first.
    for (const f of result.findings.filter((x) => x.ruleId.startsWith("secret."))) {
      assert.equal(f.patch, undefined);
      assert.match(f.fixPrompt ?? "", /Rotate\/revoke this key first/);
    }
  } finally {
    t.cleanup();
  }
});

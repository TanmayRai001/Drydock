/**
 * Review 2: the patch engine must not leak secrets. Fake secrets (built at run time) are planted
 * in many shapes inside the very functions that get patched: template literals, string
 * concatenations, object literals, comments, long lines, and on the patched line itself. The
 * scan result (context, fix prompt, patch before/after/diff/summary/follow-ups) and the
 * Markdown export must hold no secret value and no long slice of one.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMarkdown } from "../../src/components/scan/markdown";
import { patchFromReplacement } from "../../src/engine/fix";
import { runAiFix } from "../../src/engine/llm";
import { scanDirectory } from "../../src/engine/scan";
import type { Finding } from "../../src/engine/types";
import { ALNUM, fake, make, tempTree } from "../engine/helpers";

const LEAK_SLICE = 10;

function assertNoLeak(haystack: string, secrets: Record<string, string>, where: string): void {
  for (const [name, value] of Object.entries(secrets)) {
    assert.ok(!haystack.includes(value), `${where}: full ${name} leaked`);
    const body = value.slice(Math.min(8, Math.floor(value.length / 3)));
    for (let i = 0; i + LEAK_SLICE <= body.length; i += 3) {
      assert.ok(!haystack.includes(body.slice(i, i + LEAK_SLICE)), `${where}: a slice of ${name} leaked`);
    }
  }
}

describe("review2: patches never carry secrets", () => {
  it("plants secrets around every patched sink and finds none in the result", async () => {
    const s = {
      tpl: make.stripeLive(201),
      concat: make.github(202),
      obj: make.openai(203),
      comment: make.anthropic(204),
      longLine: make.sendgrid(205),
      sameLine: make.google(206),
      apiKeyVar: "Kx9" + fake(29, ALNUM, 207),
      pwd: "Pw4" + fake(21, ALNUM, 208),
      redirectLine: make.npm(209),
      cmd: make.slack(210),
    };
    const routes = [
      `const express = require("express");`,
      `const { Pool } = require("pg");`,
      `const { exec } = require("child_process");`,
      `const fs = require("fs");`,
      `const path = require("path");`,
      `const pool = new Pool();`,
      `const app = express();`,
      `app.get("/notes/:id", async (req, res) => {`,
      `  const headers = { Authorization: \`Bearer ${s.tpl}\` };`,
      `  const auth = "token " + "${s.concat}";`,
      `  const client = { apiKey: "${s.obj}", retries: 2 };`,
      `  // old key: ${s.comment}`,
      `  const banner = "${"x".repeat(260)}" + "${s.longLine}";`,
      `  const { rows } = await pool.query(\`SELECT * FROM notes WHERE id = \${req.params.id}\`); const k = "${s.sameLine}";`,
      `  res.json({ rows, headers, auth, client, banner, k });`,
      `});`,
      `app.get("/sum", (req, res) => {`,
      `  const apiKey = "${s.apiKeyVar}";`,
      `  const total = eval(req.query.expr);`,
      `  res.json({ total, apiKey });`,
      `});`,
      `app.get("/go", (req, res) => {`,
      `  const dbPassword = "${s.pwd}";`,
      `  res.redirect(req.query.next); // ${s.redirectLine}`,
      `});`,
      `app.get("/export", (req, res) => {`,
      `  const hook = "${s.cmd}";`,
      `  exec("tar -czf out.tgz " + req.query.dir, () => res.send(hook));`,
      `});`,
      `app.get("/file", (req, res) => {`,
      `  const token = "${s.tpl}";`,
      `  res.sendFile(path.join(__dirname, "files", req.query.name), { headers: { token } });`,
      `});`,
      // Secrets near (not on) the patched lines: the patch is shown, the context is redacted.
      `app.get("/back", (req, res) => {`,
      `  const cfg = { secret: \`${s.pwd}\` };`,
      `  console.log(cfg);`,
      `  res.redirect(req.query.to);`,
      `});`,
      `app.get("/n2/:id", async (req, res) => {`,
      `  const header = "Bearer " + "${s.concat}";`,
      `  const { rows } = await pool.query("SELECT * FROM notes WHERE id = " + req.params.id);`,
      `  res.json({ rows, header });`,
      `});`,
      `module.exports = app;`,
      ``,
    ].join("\n");
    const t = tempTree({ "package.json": JSON.stringify({ name: "leak-fixture", dependencies: { express: "4", pg: "8" } }), "src/routes.js": routes });
    try {
      const result = await scanDirectory(t.dir, { label: "https://github.com/example/leak-fixture" });
      const rules = new Set(result.findings.map((f) => f.ruleId));
      for (const r of ["inject.sql", "inject.code", "redirect.open", "inject.command", "path.traversal", "secret.hardcoded"]) assert.ok(rules.has(r), `fixture triggers ${r}: ${[...rules].join(", ")}`);
      assert.ok(result.findings.some((f) => f.context), "contexts were captured");
      assert.ok(result.findings.some((f) => f.fixPrompt), "fix prompts were built");
      assertNoLeak(JSON.stringify(result), s, "ScanResult JSON");
      assertNoLeak(buildMarkdown(result), s, "Markdown export");

      assert.ok(result.findings.filter((f) => f.patch).length >= 3, `patches were produced: ${result.findings.filter((f) => f.patch).map((f) => f.ruleId).join(", ")}`);
      // Patches that were shown must be real file text (so they apply) and secret-free.
      const lines = routes.split("\n");
      for (const f of result.findings) {
        if (!f.patch) continue;
        assert.equal(lines.slice(f.patch.startLine - 1, f.patch.endLine).join("\n"), f.patch.before, `${f.ruleId}: before is the real file text`);
        assert.ok(!f.patch.before.includes("•") && !f.patch.after.includes("•"), `${f.ruleId}: no redaction marks in a patch`);
      }
    } finally {
      t.cleanup();
    }
  });

  it("an AI replacement that contains a secret, or a redacted region, gives no patch", async () => {
    const key = make.stripeLive(220);
    const finding: Finding = {
      id: "f1",
      ruleId: "inject.sql",
      severity: "high",
      title: "SQL query built from req.params.id",
      file: "src/a.js",
      line: 2,
      snippet: [],
      inTestCode: false,
      confidence: "high",
      context: {
        startLine: 1,
        endLine: 3,
        code: ['app.get("/n/:id", async (req, res) => {', "  res.json(await pool.query(`SELECT * FROM n WHERE id = ${req.params.id}`));", "});"].join("\n"),
      },
    };
    const good = ['app.get("/n/:id", async (req, res) => {', '  res.json(await pool.query("SELECT * FROM n WHERE id = $1", [req.params.id]));', "});"].join("\n");
    assert.equal(patchFromReplacement(finding, good, "ai")?.verification.verified, true, "control: a clean replacement verifies");
    const leaky = good.replace("});", `  const k = "${key}";\n});`);
    assert.equal(patchFromReplacement(finding, leaky, "ai"), null, "a replacement holding a secret is dropped");

    const redacted: Finding = { ...finding, context: { ...finding.context!, code: finding.context!.code.replace("});", '  const k = "sk_l••••••";\n});'), endLine: 4 } };
    assert.equal(patchFromReplacement(redacted, good, "ai"), null, "a redacted region can't be patched");
  });

  it("runAiFix explains why a redacted region gets no AI patch", async () => {
    const { fixDeps } = await import("../../src/engine/llm");
    const { transport } = await import("../../src/engine/llm/net");
    const saved = transport.fetch;
    transport.fetch = async () =>
      new Response(JSON.stringify({ message: { content: JSON.stringify({ explanation: "Use parameters.", replacement: "x" }) } }), { status: 200, headers: { "content-type": "application/json" } });
    const savedPatch = fixDeps.patchFromReplacement;
    let called = false;
    fixDeps.patchFromReplacement = (...a) => {
      called = true;
      return savedPatch(...a);
    };
    try {
      const finding = {
        id: "f2", ruleId: "inject.sql", severity: "high" as const, title: "SQL", file: "a.js", line: 1, snippet: [], inTestCode: false, confidence: "high" as const,
        context: { startLine: 1, endLine: 1, code: 'db.query("x" + req.query.a, "sk_l••••")' },
      };
      const policy = { ollama: { enabled: true, baseUrl: "http://127.0.0.1:11434", timeoutMs: 5000, numCtx: 2048 }, byoKey: false, remoteTimeoutMs: 5000, aiHosts: null };
      const r = await runAiFix(finding, { provider: "ollama", model: "m" }, undefined, policy);
      assert.equal(r.patch, null);
      assert.match(r.note ?? "", /redacted/);
      assert.equal(called, false);
    } finally {
      transport.fetch = saved;
      fixDeps.patchFromReplacement = savedPatch;
    }
  });
});

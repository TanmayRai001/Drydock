/**
 * Review regression test: no full secret value may reach the client.
 *
 * A temp git repository gets fake secrets in every position a finding can quote: committed
 * .env files, source code next to other findings' context lines, hardcoded JWT and session
 * secrets (which the *code* rules report), a config module, long minified-style lines where a
 * secret straddles the snippet cut, a traced flow line, test code, YAML, and git history
 * including a commit subject. The serialized ScanResult and the Markdown export are then
 * searched for every secret and for any long slice of one.
 *
 * Fake secrets are built at runtime (see ../engine/helpers.ts); none is written literally.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { buildMarkdown } from "../../src/components/scan/markdown";
import { scanDirectory } from "../../src/engine/scan";
import { ALNUM, fake, make, tempTree } from "../engine/helpers";

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
}

/** Every slice of `secret` this long counts as a leak (redact() keeps at most 4 characters). */
const LEAK_SLICE = 10;

function assertNoLeak(haystack: string, secrets: Record<string, string>, where: string): void {
  for (const [name, value] of Object.entries(secrets)) {
    assert.ok(!haystack.includes(value), `${where}: full ${name} leaked`);
    // Slices taken from the part after the provider prefix, which redact() never keeps.
    const body = value.slice(Math.min(8, Math.floor(value.length / 3)));
    for (let i = 0; i + LEAK_SLICE <= body.length; i += 3) {
      const slice = body.slice(i, i + LEAK_SLICE);
      assert.ok(!haystack.includes(slice), `${where}: a ${LEAK_SLICE}-character slice of ${name} leaked ("${slice.slice(0, 3)}…")`);
    }
  }
}

describe("review: redaction of every reported field", () => {
  it("no secret value, or any long slice of one, appears in the ScanResult JSON or Markdown export", async () => {
    const s = {
      stripeEnv: make.stripeLive(101),
      dbPassword: "Hq7" + fake(13, ALNUM, 102),
      envGeneric: fake(32, ALNUM, 103),
      stripeCode: make.stripeLive(104),
      awsId: make.awsKeyId(105),
      awsSecret: make.awsSecret(106),
      github: make.github(107),
      jwtSecret: "jw" + fake(30, ALNUM, 108),
      sessionSecret: "se" + fake(30, ALNUM, 109),
      cookieSecret: "ck" + fake(30, ALNUM, 110),
      longLine: make.openai(111),
      flowLine: make.anthropic(112),
      testCode: make.sendgrid(113),
      yaml: make.npm(114),
      fallback: "fb" + fake(28, ALNUM, 115),
      deleted: make.slack(116),
      inSubject: make.github(117),
      deletedEnv: "Wp3" + fake(17, ALNUM, 118),
      pemBody: make.pemBody(119),
    };

    const server = [
      `const express = require("express");`,
      `const jwt = require("jsonwebtoken");`,
      `const session = require("express-session");`,
      `const Stripe = require("stripe");`,
      `const stripe = new Stripe("${s.stripeCode}"); // ${s.github}`,
      `const app = express();`,
      `app.use(session({ secret: "${s.sessionSecret}", resave: false }));`,
      `app.get("/user", (req, res) => {`,
      `  const id = req.query.id; // ${s.flowLine}`,
      `  db.query("SELECT * FROM users WHERE id = " + id);`,
      `});`,
      `app.post("/login", (req, res) => {`,
      `  const token = jwt.sign({ sub: req.body.user }, "${s.jwtSecret}");`,
      `  const other = jwt.verify(req.body.t, process.env.JWT_SECRET || "${s.fallback}");`,
      `  res.send("<p>" + req.query.name + "</p>");`,
      `});`,
      // A long line whose secret straddles the 240-character snippet cut.
      `const banner = "${"x".repeat(220)}"; const KEY = "${s.longLine}"; res.send(req.query.q + "${"y".repeat(40)}");`,
      `const aws = { accessKeyId: "${s.awsId}",`,
      `  secretAccessKey: "${s.awsSecret}" };`,
      `module.exports = app;`,
    ].join("\n");

    const t = tempTree({
      "package.json": JSON.stringify({ name: "redaction-fixture", private: true }),
      "src/server.js": server,
      "config/keys.js": `module.exports = { cookieSecret: "${s.cookieSecret}" };\n`,
      "src/app.js": `const session = require("express-session");\nconst { cookieSecret } = require("../config/keys");\napp.use(session({ secret: cookieSecret }));\n`,
      ".env": `NODE_ENV=production\nSTRIPE_SECRET_KEY=${s.stripeEnv}\nDATABASE_URL=postgres://app:${s.dbPassword}@db.prod-cluster.net:5432/app\nSESSION_TOKEN=${s.envGeneric}\n`,
      "test/fixtures.test.js": `const SENDGRID = "${s.testCode}";\n`,
      "deploy/config.yml": `registry:\n  token: ${s.yaml}\n`,
      "keys/server.pem": `-----BEGIN RSA PRIVATE` + ` KEY-----\n${s.pemBody}\n-----END RSA PRIVATE` + " KEY-----\n",
    });
    try {
      git(t.dir, "init", "-q");
      git(t.dir, "add", ".");
      git(t.dir, "commit", "-q", "-m", "Initial commit");
      // History: a secret file and a real .env committed, then deleted; a secret in a commit subject.
      writeFileSync(path.join(t.dir, "src/slack.js"), `export const hook = "${s.deleted}";\n`);
      writeFileSync(path.join(t.dir, ".env.production"), `API_SECRET=${s.deletedEnv}\n`);
      git(t.dir, "add", ".");
      git(t.dir, "commit", "-q", "-m", `Add slack (token ${s.inSubject})`);
      rmSync(path.join(t.dir, "src/slack.js"));
      rmSync(path.join(t.dir, ".env.production"));
      git(t.dir, "add", "-A");
      git(t.dir, "commit", "-q", "-m", "Remove secrets");

      const result = await scanDirectory(t.dir, { label: "https://github.com/example/redaction-fixture" });

      // The fixture must actually exercise every path, or the test proves nothing.
      const rules = new Set(result.findings.map((f) => f.ruleId));
      for (const r of ["secret.hardcoded", "secret.env-committed", "secret.history", "auth.jwt", "config.insecure-session", "inject.sql", "xss.reflected"]) {
        assert.ok(rules.has(r), `fixture should trigger ${r}; got ${[...rules].join(", ")}`);
      }
      assert.ok(result.findings.some((f) => f.flow?.some((st) => st.code.includes("req.query.id"))), "a traced flow through the commented line");
      assert.ok(result.findings.some((f) => f.commit), "a history finding with commit info");

      assertNoLeak(JSON.stringify(result), s, "ScanResult JSON");
      assertNoLeak(buildMarkdown(result), s, "Markdown export");
    } finally {
      t.cleanup();
    }
  });
});

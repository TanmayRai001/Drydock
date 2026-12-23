import { test } from "node:test";
import assert from "node:assert/strict";
import { apply, changes, fixed } from "./helpers";

/* ------------------------------------------------------------- inject.sql */

test("sql: sequelize concatenation becomes ? + replacements (variable declared first)", () => {
  const code = `const db = require("./models");
module.exports.search = function (req, res) {
  var query = "SELECT name FROM Users WHERE login='" + req.body.login + "'";
  db.sequelize.query(query, {
    model: db.User
  }).then((u) => res.json(u));
};
`;
  const [f] = fixed(code, "inject.sql");
  assert.ok(f.patch, "expected a patch");
  assert.equal(f.patch.source, "rule");
  assert.equal(f.patch.verification.verified, true);
  assert.deepEqual(changes(f), [
    `-  var query = "SELECT name FROM Users WHERE login='" + req.body.login + "'";`,
    `+  var query = "SELECT name FROM Users WHERE login=?";`,
    `+    replacements: [req.body.login],`,
  ]);
  assert.match(apply(code, f), /model: db\.User/);
});

test("sql: pg template literal becomes $1 with a values array", () => {
  const code = `const { Pool } = require("pg");
const pool = new Pool();
app.get("/u", async (req, res) => {
  const rows = await pool.query(\`SELECT * FROM users WHERE id = \${req.query.id} AND name = '\${req.query.name}'\`);
  res.json(rows);
});
`;
  const [f] = fixed(code, "inject.sql");
  assert.equal(f.patch?.verification.verified, true);
  assert.deepEqual(changes(f).slice(1), ["+  const rows = await pool.query(`SELECT * FROM users WHERE id = $1 AND name = $2`, [req.query.id, req.query.name]);"]);
});

test("sql: mysql callback style gets the values array before the callback; LIKE keeps its wildcards", () => {
  const code = `const mysql = require("mysql");
const connection = mysql.createConnection({});
app.get("/s", (req, res) => {
  connection.query("SELECT * FROM p WHERE name LIKE '%" + req.query.q + "%'", (err, rows) => res.json(rows));
});
`;
  const [f] = fixed(code, "inject.sql");
  assert.equal(f.patch?.verification.verified, true);
  assert.equal(changes(f)[1], `+  connection.query("SELECT * FROM p WHERE name LIKE ?", [\`%\${req.query.q}%\`], (err, rows) => res.json(rows));`);
});

test("sql: declines when the driver can't be identified", () => {
  const code = `app.get("/u", async (req, res) => {
  const rows = await db.query("SELECT * FROM users WHERE id = " + req.query.id);
  res.json(rows);
});
`;
  const [f] = fixed(code, "inject.sql");
  assert.ok(f, "finding expected");
  assert.equal(f.patch, undefined);
  assert.match(f.fixPrompt ?? "", /parameterised query/);
});

test("sql: declines when the value sits where a placeholder can't go (column name)", () => {
  const code = `const { Pool } = require("pg");
const pool = new Pool();
app.get("/u", async (req, res) => {
  const rows = await pool.query("SELECT * FROM users ORDER BY " + req.query.sort);
  res.json(rows);
});
`;
  const [f] = fixed(code, "inject.sql");
  assert.ok(f);
  assert.equal(f.patch, undefined);
});

/* ------------------------------------------------------------ inject.code */

test("code: eval of a numeric field with an existing isNaN check becomes Number()", () => {
  const code = `this.update = (req, res) => {
  const preTax = eval(req.body.preTax);
  if (isNaN(preTax) || preTax < 0) return res.send("bad");
  res.send("ok " + preTax);
};
`;
  const [f] = fixed(code, "inject.code");
  assert.equal(f.patch?.verification.verified, true);
  assert.deepEqual(changes(f), ["-  const preTax = eval(req.body.preTax);", "+  const preTax = Number(String(req.body.preTax).trim() || NaN);"]);
});

test("code: numeric use without a NaN check adds one that answers 400", () => {
  const code = `app.post("/q", (req, res) => {
  const qty = eval(req.body.qty);
  res.send(String(qty * 2));
});
`;
  const [f] = fixed(code, "inject.code");
  assert.equal(f.patch?.verification.verified, true);
  assert.deepEqual(changes(f), [
    "-  const qty = eval(req.body.qty);",
    "+  const qty = parseInt(req.body.qty, 10);",
    '+  if (Number.isNaN(qty)) return res.status(400).send("Invalid number");',
  ]);
});

test("code: eval('(' + x + ')') becomes JSON.parse(x)", () => {
  const code = `app.post("/j", (req, res) => {
  const data = eval("(" + req.body.data + ")");
  res.json(data);
});
`;
  const [f] = fixed(code, "inject.code");
  assert.equal(f.patch?.verification.verified, true);
  assert.equal(changes(f)[1], "+  const data = JSON.parse(req.body.data);");
});

test("code: node-serialize unserialize becomes JSON.parse", () => {
  const code = `var serialize = require("node-serialize");
module.exports.bulk = function (req, res) {
  var products = serialize.unserialize(req.body.products);
  res.json(products);
};
`;
  const [f] = fixed(code, "inject.code");
  assert.equal(f.patch?.verification.verified, true);
  assert.equal(changes(f)[1], "+  var products = JSON.parse(req.body.products);");
});

test("code: declines when intent is unclear", () => {
  const code = `app.post("/x", (req, res) => {
  const out = eval(req.body.expr);
  res.send(String(out));
});
`;
  const [f] = fixed(code, "inject.code");
  assert.ok(f);
  assert.equal(f.patch, undefined);
});

/* ----------------------------------------------------------- inject.nosql */

test("nosql: $where with this.field comparisons becomes query operators", () => {
  const code = `function dao(userId, threshold, col) {
  const parsedUserId = parseInt(userId);
  return col.find({
    $where: \`this.userId == \${parsedUserId} && this.stocks > '\${threshold}'\`
  });
}
`;
  const [f] = fixed(code, "inject.nosql");
  assert.equal(f.patch?.verification.verified, true);
  assert.equal(changes(f)[1], "+    userId: parsedUserId, stocks: { $gt: Number(threshold) }");
});

test("nosql: quoted === comparison becomes a String() equality", () => {
  const code = `app.get("/t/:id", (req, res) => {
  db.orders.find({ $where: \`this.orderId === '\${req.params.id}'\` }).then((o) => res.json(o));
});
`;
  const [f] = fixed(code, "inject.nosql");
  assert.equal(f.patch?.verification.verified, true);
  assert.equal(changes(f)[1], "+  db.orders.find({ orderId: String(req.params.id) }).then((o) => res.json(o));");
});

test("nosql: request field filter is forced to a string everywhere in the handler", () => {
  const code = `app.post("/like", async (req, res) => {
  const id = req.body.id;
  const review = await db.reviews.findOne({ _id: id });
  await db.reviews.update({ _id: id }, { $inc: { likes: 1 } });
  res.json(review);
});
`;
  const [f] = fixed(code, "inject.nosql");
  assert.equal(f.patch?.verification.verified, true);
  assert.deepEqual(changes(f).filter((l) => l.startsWith("+")), [
    "+  const review = await db.reviews.findOne({ _id: String(id) });",
    "+  await db.reviews.update({ _id: String(id) }, { $inc: { likes: 1 } });",
  ]);
});

test("nosql: $where that is more than an AND of comparisons gets no patch", () => {
  const code = `app.get("/t", (req, res) => {
  db.orders.find({ $where: "this.a == " + req.query.a + " || this.b == 1" }).then((o) => res.json(o));
});
`;
  const [f] = fixed(code, "inject.nosql");
  assert.ok(f);
  assert.equal(f.patch, undefined);
});

/* --------------------------------------------------------- inject.command */

test("command: exec with a simple command becomes execFile with an args array", () => {
  const code = `const exec = require('child_process').exec;
module.exports.ping = function (req, res) {
  exec('ping -c 2 ' + req.body.address, function (err, stdout) {
    res.send(stdout);
  });
};
`;
  const [f] = fixed(code, "inject.command");
  assert.equal(f.patch?.verification.verified, true);
  assert.deepEqual(changes(f), [
    "+const execFile = require('child_process').execFile;",
    "-  exec('ping -c 2 ' + req.body.address, function (err, stdout) {",
    "+  execFile('ping', ['-c', '2', req.body.address], function (err, stdout) {",
  ]);
});

test("command: destructured import gains execFile", () => {
  const code = `const { exec } = require("child_process");
app.get("/d", (req, res) => {
  exec(\`dig +short \${req.query.host}\`, (e, out) => res.send(out));
});
`;
  const [f] = fixed(code, "inject.command");
  assert.equal(f.patch?.verification.verified, true);
  assert.deepEqual(changes(f), [
    '-const { exec } = require("child_process");',
    '+const { exec, execFile } = require("child_process");',
    "-  exec(`dig +short ${req.query.host}`, (e, out) => res.send(out));",
    '+  execFile("dig", ["+short", req.query.host], (e, out) => res.send(out));',
  ]);
});

test("command: declines when the command uses shell features", () => {
  const code = `const { exec } = require("child_process");
app.get("/d", (req, res) => {
  exec("grep " + req.query.q + " /var/log/app.log | head -5", (e, out) => res.send(out));
});
`;
  const [f] = fixed(code, "inject.command");
  assert.ok(f);
  assert.equal(f.patch, undefined);
});

/* ------------------------------------------------------------------- xss */

test("xss.dangerous-html: JSX __html is wrapped with DOMPurify and the install is a follow-up", () => {
  const code = `import React from "react";
export function Bio({ html }) {
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}
`;
  const [f] = fixed(code, "xss.dangerous-html", "src/components/Bio.jsx");
  assert.equal(f.patch?.verification.verified, true);
  assert.deepEqual(changes(f), [
    '+import DOMPurify from "dompurify";',
    "-  return <div dangerouslySetInnerHTML={{ __html: html }} />;",
    "+  return <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(html) }} />;",
  ]);
  assert.match(f.patch!.followUps[0], /npm install dompurify/);
  assert.match(f.patch!.followUps[0], /not in your package\.json/);
});

test("xss.reflected: user values are escaped with an inline helper", () => {
  const code = `const express = require("express");
const app = express();
app.get("/hi", (req, res) => {
  res.send("<h1>Hello " + req.query.name + "</h1>");
});
`;
  const [f] = fixed(code, "xss.reflected");
  assert.equal(f.patch?.verification.verified, true);
  const out = apply(code, f);
  assert.match(out, /res\.send\("<h1>Hello " \+ escapeHtml\(req\.query\.name\) \+ "<\/h1>"\);/);
  assert.match(out, /function escapeHtml\(value\) \{/);
});

/* ---------------------------------------------------------- redirect.open */

test("redirect: only same-site paths are followed, otherwise /", () => {
  const code = `app.get("/learn", (req, res) => {
  return res.redirect(req.query.url);
});
`;
  const [f] = fixed(code, "redirect.open");
  assert.equal(f.patch?.verification.verified, true);
  assert.deepEqual(changes(f).filter((l) => !l.includes("//")), [
    "-  return res.redirect(req.query.url);",
    "+  const redirectTarget = String(req.query.url);",
    '+  return res.redirect(/^\\/(?![\\/\\\\])[^\\x00-\\x20\\x7f]*$/.test(redirectTarget) ? redirectTarget : "/");',
  ]);
  // The check itself: same-site paths pass, other sites do not (more cases in tests/review2).
  const re = /^\/(?![/\\])[^\x00-\x20\x7f]*$/;
  assert.equal(re.test("/account"), true);
  assert.equal(re.test("//evil.example"), false);
  assert.equal(re.test("/\\evil.example"), false);
  assert.equal(re.test("https://evil.example"), false);
});

test("redirect: declines when the handler already checks the target (allow-list may be intended)", () => {
  const code = `app.get("/r", (req, res) => {
  const to = req.query.to;
  if (isRedirectAllowed(to)) res.redirect(to);
});
`;
  const [f] = fixed(code, "redirect.open");
  assert.ok(f);
  assert.equal(f.patch, undefined);
});

/* --------------------------------------------------------- path.traversal */

test("path: basename + resolved-root check before reading", () => {
  const code = `const fs = require("fs");
app.get("/file", (req, res) => {
  const data = fs.readFileSync("./uploads/" + req.query.name + ".txt", "utf8");
  res.send(data);
});
`;
  const [f] = fixed(code, "path.traversal");
  assert.equal(f.patch?.verification.verified, true);
  assert.deepEqual(changes(f), [
    '+const path = require("path");',
    '-  const data = fs.readFileSync("./uploads/" + req.query.name + ".txt", "utf8");',
    '+  const baseDir = path.resolve("./uploads/");',
    '+  const filePath = path.resolve(baseDir, path.basename(String(req.query.name)) + ".txt");',
    '+  if (!filePath.startsWith(baseDir + path.sep)) return res.status(400).send("Invalid file name");',
    '+  const data = fs.readFileSync(filePath, "utf8");',
  ]);
});

/* ------------------------------------------------------------ config/auth */

test("session: secure: false becomes production-only secure; literal secret patch is withheld", () => {
  const code = `const session = require("express-session");
app.use(session({
  secret: "keyboard cat",
  resave: false,
  cookie: { secure: false }
}));
`;
  const fs = fixed(code, "config.insecure-session");
  const secure = fs.find((f) => /plain HTTP/.test(f.title))!;
  assert.equal(secure.patch?.verification.verified, true);
  assert.deepEqual(changes(secure), ["-  cookie: { secure: false }", '+  cookie: { secure: process.env.NODE_ENV === "production" }']);
  // The secret line would have to be shown redacted, so no patch can match the real file.
  const secret = fs.find((f) => /secret written/.test(f.title))!;
  assert.equal(secret.patch, undefined);
  assert.match(secret.fixPrompt ?? "", /environment variable/);
});

test("auth.jwt: fallback secret is withheld but the none-algorithm fix is offered", () => {
  const code = `const jwt = require("jsonwebtoken");
function check(token) {
  return jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256", "none"] });
}
`;
  const [f] = fixed(code, "auth.jwt");
  assert.equal(f.patch?.verification.verified, true);
  assert.deepEqual(changes(f), [
    '-  return jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256", "none"] });',
    '+  return jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] });',
  ]);
});

test("cors: every bare cors() call gets an allow-list from CORS_ORIGINS", () => {
  const code = `import express from "express";
import cors from "cors";
const app = express();
app.options("*", cors());
app.use(cors());
`;
  const [f] = fixed(code, "config.cors", "src/server.mjs");
  assert.equal(f.patch?.verification.verified, true);
  const out = apply(code, f);
  assert.match(out, /const allowedOrigins = \(process\.env\.CORS_ORIGINS \?\? ""\)\.split\(","\)/);
  assert.equal((out.match(/cors\(\{ origin: allowedOrigins \}\)/g) ?? []).length, 2);
  assert.match(f.patch!.followUps[0], /CORS_ORIGINS/);
});

test("weak hash: patch only when bcrypt is already imported", () => {
  const without = `const crypto = require("crypto");
function hashPassword(password) {
  return crypto.createHash("md5").update(password).digest("hex");
}
`;
  const [a] = fixed(without, "crypto.weak-password-hash");
  assert.ok(a);
  assert.equal(a.patch, undefined);
  const withBcrypt = `const crypto = require("crypto");
const bcrypt = require("bcrypt");
function hashPassword(password) {
  return crypto.createHash("md5").update(password).digest("hex");
}
`;
  const [b] = fixed(withBcrypt, "crypto.weak-password-hash");
  assert.equal(b.patch?.verification.verified, true);
  assert.equal(changes(b)[1], "+  return bcrypt.hashSync(password, 12);");
  assert.ok(b.patch!.followUps.some((x) => /migrate/.test(x)));
});

/* ---------------------------------------------------------------- general */

test("findings in test code get a prompt but no patch", () => {
  const code = `app.get("/learn", (req, res) => res.redirect(req.query.url));
`;
  const [f] = fixed(code, "redirect.open", "test/server.test.js");
  assert.ok(f);
  assert.equal(f.patch, undefined);
  assert.ok(f.fixPrompt);
});

test("patch.before is exactly the original lines startLine..endLine", () => {
  const code = `const { Pool } = require("pg");\nconst pool = new Pool();\napp.get("/u", async (req, res) => {\n  res.json(await pool.query("SELECT * FROM t WHERE id = " + req.query.id));\n});\n`;
  const [f] = fixed(code, "inject.sql");
  const lines = code.split("\n");
  assert.equal(f.patch!.before, lines.slice(f.patch!.startLine - 1, f.patch!.endLine).join("\n"));
  assert.ok(f.patch!.diff.startsWith("--- a/src/server.js\n+++ b/src/server.js\n@@ -1,5 +1,5 @@\n"));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { flowStr, scanRule } from "./helpers";

/* ------------------------------------------------------------- inject.sql */

test("sql: concatenated req.body value into sequelize.query, with flow", () => {
  const code = `
const db = require("./models");
module.exports.search = function (req, res) {
  var query = "SELECT name FROM Users WHERE login='" + req.body.login + "'";
  db.sequelize.query(query).then((u) => res.json(u));
};`;
  const f = scanRule("inject.sql", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "high");
  assert.equal(f[0].confidence, "high");
  assert.equal(f[0].title, "SQL query built from req.body.login");
  assert.equal(f[0].line, 5);
  assert.equal(flowStr(f[0]), "source:4:req.body.login > sink:5:db.sequelize.query(…)");
  assert.match(f[0].flow![0].code, /^var query = "SELECT name FROM Users/);
});

test("sql: template literal with destructured query param through two variables", () => {
  const code = `
app.get("/u", async (req, res) => {
  const { id } = req.query;
  const userId = id.trim();
  const sql = \`SELECT * FROM users WHERE id = \${userId}\`;
  const rows = await pool.query(sql);
  res.json(rows);
});`;
  const f = scanRule("inject.sql", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].title, "SQL query built from req.query.id");
  assert.equal(flowStr(f[0]), "source:3:req.query.id > pass:4:userId > pass:5:sql > sink:6:pool.query(…)");
});

test("sql: knex.raw and prisma.$queryRawUnsafe with interpolation", () => {
  const code = `
export async function GET(request) {
  const name = new URL(request.url).searchParams.get("name");
  await prisma.$queryRawUnsafe(\`SELECT * FROM "User" WHERE name = '\${name}'\`);
  await knex.raw("select * from t where a = '" + name + "'");
}`;
  const f = scanRule("inject.sql", code, "app/api/users/route.ts");
  assert.equal(f.length, 2);
  assert.ok(f.every((x) => x.confidence === "high"));
  assert.match(f[0].title, /new URL\(request\.url\)\.searchParams\.get\("name"\)/);
});

test("sql: untraced interpolation of a function parameter is medium confidence", () => {
  const code = `
async function findUser(db, email) {
  return db.query(\`SELECT * FROM users WHERE email = '\${email}'\`);
}`;
  const f = scanRule("inject.sql", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].confidence, "medium");
  assert.equal(f[0].flow, undefined);
  assert.match(f[0].title, /inserting email/);
});

test("sql negative: tagged templates (sql``, Prisma $queryRaw``) are safe", () => {
  const code = `
app.get("/u", async (req, res) => {
  const id = req.query.id;
  await sql\`SELECT * FROM users WHERE id = \${id}\`;
  await prisma.$queryRaw\`SELECT * FROM users WHERE id = \${id}\`;
  await db.query(sql\`SELECT * FROM users WHERE id = \${id}\`);
});`;
  assert.equal(scanRule("inject.sql", code).length, 0);
});

test("sql negative: parameterised queries and literal-only strings", () => {
  const code = `
app.get("/u", async (req, res) => {
  await pool.query("SELECT * FROM users WHERE id = $1", [req.query.id]);
  await pool.query({ text: "SELECT * FROM users WHERE id = $1", values: [req.params.id] });
  await db.query("SELECT * FROM users WHERE " + "active = 1");
  const q = { text: "SELECT 1 WHERE a = $1", values: [req.body.a] };
  await db.query(q);
});`;
  assert.equal(scanRule("inject.sql", code).length, 0);
});

test("sql negative: parseInt'd id, constants, placeholders and table-name constants", () => {
  const code = `
const TABLE = "users";
app.get("/u", async (req, res) => {
  const id = parseInt(req.query.id, 10);
  await db.query(\`SELECT * FROM \${TABLE} WHERE id = \${id}\`);
  await db.query("SELECT * FROM users WHERE id = " + Number(req.params.id));
  const ids = req.body.ids;
  await db.query(\`SELECT * FROM users WHERE id IN (\${ids.map(() => "?").join(",")})\`, ids);
  await db.query(\`SELECT * FROM users LIMIT \${Math.min(100, 5)}\`);
});`;
  assert.equal(scanRule("inject.sql", code).length, 0);
});

test("sql negative: non-database .query() calls and non-SQL text", () => {
  const code = `
app.get("/u", (req, res) => {
  const el = document.query(\`#\${req.query.id}\`);
  router.query(req.query.x);
  cache.get("k:" + req.query.k);
  graphql.query({ query: gql\`{ user(id: 1) { name } }\` });
});`;
  assert.equal(scanRule("inject.sql", code).length, 0);
});

test("sql: reassignment with a sanitiser clears the taint", () => {
  const code = `
app.get("/u", (req, res) => {
  let id = req.query.id;
  id = parseInt(id);
  db.query("SELECT * FROM t WHERE id = " + id);
});`;
  assert.equal(scanRule("inject.sql", code).length, 0);
});

test("sql: validation call on the tainted value lowers confidence", () => {
  const code = `
app.get("/u", (req, res) => {
  const id = req.query.id;
  if (!validator.isUUID(id)) return res.sendStatus(400);
  db.query("SELECT * FROM t WHERE id = '" + id + "'");
});`;
  const f = scanRule("inject.sql", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].confidence, "medium");
});

/* ----------------------------------------------------------- inject.nosql */

test("nosql: $where built from a request value (traced) and from a parameter (untraced)", () => {
  const code = `
app.get("/r/:id", (req, res) => {
  const id = req.params.id;
  db.reviews.find({ $where: "this.product == " + id });
});
function byThreshold(threshold) {
  return { $where: \`this.stocks > '\${threshold}'\` };
}`;
  const f = scanRule("inject.nosql", code);
  assert.equal(f.length, 2);
  assert.equal(f[0].confidence, "high");
  assert.equal(f[0].title, "MongoDB $where code built from req.params.id");
  // the source sits in the declaration of id, so no separate pass step is emitted for it
  assert.equal(flowStr(f[0]), "source:3:req.params.id > sink:4:$where");
  assert.equal(f[1].confidence, "medium");
});

test("nosql: whole request object as filter (find(req.body), spread of req.query)", () => {
  const code = `
router.post("/login", async (req, res) => {
  const user = await User.findOne(req.body);
  const filter = { ...req.query };
  const docs = await Item.find(filter);
});`;
  const f = scanRule("inject.nosql", code);
  assert.equal(f.length, 2);
  assert.equal(f[0].title, "Database filter taken directly from req.body");
  assert.equal(flowStr(f[1]), "source:4:req.query > sink:5:Item.find(…)");
});

test("nosql: a body field used directly as a Mongo filter value is medium confidence", () => {
  const code = `
app.post("/r", (req, res) => {
  db.reviews.update({ _id: req.body.id }, { $set: { message: req.body.message } }, { multi: true });
});`;
  const f = scanRule("inject.nosql", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].confidence, "medium");
});

test("nosql negatives: Sequelize where clause, String() coerced field, $where with parseInt, ORM instance update", () => {
  const code = `
app.post("/r", async (req, res) => {
  await User.findOne({ where: { email: req.body.email } });
  await User.findOne({ email: String(req.body.email) });
  const t = parseInt(req.query.t, 10);
  await Alloc.find({ $where: \`this.stocks > \${t}\` });
  await user.update({ username: req.body.username });
  const arr = [1, 2].find((x) => x === req.body.n);
  await Item.find({ name: req.params.name });
});`;
  assert.equal(scanRule("inject.nosql", code).length, 0);
});

test("nosql negative: $where with a function or a literal string", () => {
  const code = `
db.c.find({ $where: function () { return this.a > 1; } });
db.c.find({ $where: "this.a > 1" });`;
  assert.equal(scanRule("inject.nosql", code).length, 0);
});

/* --------------------------------------------------------- inject.command */

test("command: exec with req.body concatenation is critical with flow", () => {
  const code = `
const exec = require("child_process").exec;
module.exports.ping = function (req, res) {
  exec("ping -c 2 " + req.body.address, function (err, stdout) {
    res.render("ping", { output: stdout });
  });
};`;
  const f = scanRule("inject.command", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "critical");
  assert.equal(flowStr(f[0]), "source:4:req.body.address > sink:4:exec(…)");
});

test("command: spawn with shell: true and execSync via namespace import", () => {
  const code = `
import * as cp from "node:child_process";
import { spawn } from "child_process";
export function run(req, res) {
  const file = req.query.file;
  spawn("convert", [file, "out.png"], { shell: true });
  cp.execSync(\`git log \${req.params.ref}\`);
}`;
  const f = scanRule("inject.command", code);
  assert.equal(f.length, 2);
  assert.ok(f.every((x) => x.severity === "critical"));
});

test("command: untraced built command is high / medium confidence", () => {
  const code = `
const { exec } = require("child_process");
function convert(name) { exec(\`convert \${name} out.png\`); }`;
  const f = scanRule("inject.command", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "high");
  assert.equal(f[0].confidence, "medium");
});

test("command negatives: regex.exec, literal commands, spawn without shell, execFile with args array", () => {
  const code = `
const { exec, spawn, execFile } = require("child_process");
app.get("/x", (req, res) => {
  const m = /a(b)/.exec(req.query.s);
  exec("ls -la");
  spawn("git", ["log", req.query.ref]);
  execFile("convert", [req.query.file, "out.png"]);
  db.exec("SELECT 1");
});`;
  assert.equal(scanRule("inject.command", code).length, 0);
});

test("command negative: build-tool files do not report untraced commands", () => {
  const code = `
const { exec } = require("child_process");
module.exports = (grunt) => { grunt.registerTask("x", (arg) => exec("NODE_ENV=" + arg + " node x.js")); };`;
  assert.equal(scanRule("inject.command", code, "Gruntfile.js").length, 0);
});

/* ------------------------------------------------------------ inject.code */

test("code: eval of req.body is critical (NodeGoat contributions)", () => {
  const code = `
this.handleContributionsUpdate = (req, res, next) => {
  const preTax = eval(req.body.preTax);
};`;
  const f = scanRule("inject.code", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "critical");
  assert.equal(f[0].title, "eval() runs req.body.preTax as code");
  assert.equal(flowStr(f[0]), "source:3:req.body.preTax > sink:3:eval()");
});

test("code: new Function, setTimeout(string), vm.runInNewContext", () => {
  const code = `
const vm = require("vm");
app.post("/calc", (req, res) => {
  const expr = req.body.expr;
  const fn = new Function("return " + expr);
  setTimeout("run(" + expr + ")", 10);
  vm.runInNewContext(expr, {});
});`;
  const f = scanRule("inject.code", code);
  assert.equal(f.length, 3);
  assert.ok(f.every((x) => x.severity === "critical"));
});

test("code: eval of an untraced value is high / medium", () => {
  const f = scanRule("inject.code", `function run(code) { return eval(code); }`);
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "high");
  assert.equal(f[0].confidence, "medium");
});

test("code negatives: literal eval, setTimeout with function, locally defined eval, constant expression", () => {
  const code = `
eval("1 + 1");
setTimeout(() => tick(), 100);
setTimeout(callback, 100);
setInterval(poll, 1000);
const ops = ["+", "-"];
const a = Math.floor(Math.random() * 10);
eval(a + ops[Math.floor(Math.random() * 2)] + 3);
function local() { const eval = (x) => x; eval(window.name); }
new Function("a", "b", "return a + b");`;
  assert.equal(scanRule("inject.code", code).length, 0);
});

test("code: node-serialize unserialize of uploaded file content (dvna)", () => {
  const code = `
var serialize = require("node-serialize");
module.exports.bulk = function (req, res) {
  var products = serialize.unserialize(req.files.products.data.toString("utf8"));
};`;
  const f = scanRule("inject.code", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "critical");
  assert.equal(flowStr(f[0]), "source:4:req.files.products.data > sink:4:unserialize()");
});

test("code negative: JSON.parse of uploads and unserialize from an unrelated module", () => {
  const code = `
const { unserialize } = require("php-serialize");
app.post("/u", (req, res) => {
  const a = JSON.parse(req.files.f.data.toString());
  const b = unserialize(req.body.s);
  fs.readFile(req.files.f.tempFilePath, () => {});
});`;
  assert.equal(scanRule("inject.code", code).length, 0);
  assert.equal(scanRule("path.traversal", code).length, 0);
});

test("nosql negative: typeof check proves the body field is a string (juice-shop noSqlReviews fix)", () => {
  const code = `
app.patch("/r", (req, res) => {
  if (typeof req.body.id !== "string") return res.status(400).send();
  db.reviews.update({ _id: req.body.id }, { $set: { message: req.body.message } });
});`;
  assert.equal(scanRule("inject.nosql", code).length, 0);
});

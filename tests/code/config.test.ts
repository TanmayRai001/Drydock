import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeCode } from "../../src/engine/detectors/code";
import { scanRule } from "./helpers";

/* -------------------------------------------------------------- auth.jwt */

test("jwt: hardcoded secret in sign and verify (literal and const)", () => {
  const code = `
const jwt = require("jsonwebtoken");
const SECRET = "super-secret-123";
function login(user) { return jwt.sign({ id: user.id }, "my-secret", { expiresIn: "1h" }); }
function check(token) { return jwt.verify(token, SECRET); }`;
  const f = scanRule("auth.jwt", code);
  assert.equal(f.length, 2);
  assert.ok(f.every((x) => x.severity === "high" && x.confidence === "high"));
  assert.match(f[0].title, /signed with a secret written in the code/);
});

test('jwt: algorithms including "none" and env fallback secret', () => {
  const code = `
import jwt from "jsonwebtoken";
export const verify = (t) => jwt.verify(t, process.env.JWT_SECRET, { algorithms: ["HS256", "none"] });
export const sign = (p) => jwt.sign(p, process.env.JWT_SECRET || "dev-secret");`;
  const f = scanRule("auth.jwt", code, "lib/auth.ts");
  assert.equal(f.length, 2);
  assert.ok(f.some((x) => /"none"/.test(x.title) && x.confidence === "high"));
  assert.ok(f.some((x) => /falls back/.test(x.title) && x.confidence === "medium"));
});

test("jwt: decode used in a handler of a file that never verifies (medium)", () => {
  const code = `
const jwt = require("jsonwebtoken");
module.exports = (req, res, next) => {
  const user = jwt.decode(req.headers.authorization.split(" ")[1]);
  if (user.role === "admin") return next();
  res.sendStatus(403);
};`;
  const f = scanRule("auth.jwt", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].confidence, "medium");
});

test("jwt negatives: env secret, public key literal, decode next to verify, unrelated sign()", () => {
  const code = `
const jwt = require("jsonwebtoken");
const PUB = "-----BEGIN PUBLIC KEY-----\\nMIIB...\\n-----END PUBLIC KEY-----";
function a(p) { return jwt.sign(p, process.env.JWT_SECRET, { algorithm: "HS256" }); }
function b(t) { return jwt.verify(t, PUB, { algorithms: ["RS256"] }); }
function c(req) { const raw = req.headers.authorization; jwt.verify(raw, process.env.S); return jwt.decode(raw); }
function d(doc) { return signer.sign(doc, "not-a-jwt"); }`;
  assert.equal(scanRule("auth.jwt", code).length, 0);
});

/* ----------------------------------------------------------- config.cors */

test("cors: reflect-any origin with credentials is high; bare cors() is low", () => {
  const code = `
const cors = require("cors");
app.use(cors({ origin: true, credentials: true }));
app.use(cors({ origin: (origin, cb) => cb(null, true), credentials: true }));
app.use(cors());`;
  const f = scanRule("config.cors", code);
  assert.equal(f.length, 3);
  assert.deepEqual(f.map((x) => x.severity), ["high", "high", "low"]);
});

test('cors: "*" with credentials (medium) and manual headers', () => {
  const code = `
import cors from "cors";
app.use(cors({ origin: "*", credentials: true }));
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
  res.setHeader("Access-Control-Allow-Credentials", "true");
  next();
});`;
  const f = scanRule("config.cors", code);
  assert.equal(f.length, 2);
  assert.equal(f[0].severity, "medium");
  assert.equal(f[1].severity, "high");
});

test("cors negatives: allow-list origins, origin from env, unrelated cors() function, other headers", () => {
  const code = `
const cors = require("cors");
app.use(cors({ origin: ["https://app.example.com"], credentials: true }));
app.use(cors({ origin: process.env.CLIENT_URL, credentials: true }));
app.use(cors({ origin: (o, cb) => cb(null, allowed.includes(o)), credentials: true }));
res.setHeader("Access-Control-Allow-Origin", "https://app.example.com");
res.setHeader("X-Frame-Options", "*");`;
  assert.equal(scanRule("config.cors", code).length, 0);
  assert.equal(scanRule("config.cors", `function cors() {}\napp.use(cors());`).length, 0);
});

/* ----------------------------------------------- crypto.weak-password-hash */

test("weak hash: md5 / sha1 of a password", () => {
  const code = `
const crypto = require("crypto");
const md5 = require("md5");
function register(user, password) {
  user.passwordHash = crypto.createHash("md5").update(password).digest("hex");
}
const hashed = md5(req.body.password);
function hashPassword(input) { return crypto.createHash("sha1").update(input).digest("hex"); }`;
  const f = scanRule("crypto.weak-password-hash", code);
  assert.equal(f.length, 3);
  assert.equal(f[0].title, "Password hashed with MD5");
  assert.equal(f[0].confidence, "high");
  assert.equal(f[2].title, "Password hashed with SHA1");
  assert.equal(f[2].confidence, "medium");
});

test("weak hash negatives: md5 of a file, etag, cache key, sha256 password, passport", () => {
  const code = `
const crypto = require("crypto");
const fileHash = crypto.createHash("md5").update(fs.readFileSync(file)).digest("hex");
const etag = crypto.createHash("sha1").update(body).digest("base64");
function cacheKey(url) { return crypto.createHash("md5").update(url).digest("hex"); }
const pw = crypto.createHash("sha256").update(password).digest("hex");
const passportId = crypto.createHash("md5").update(passport.id).digest("hex");`;
  assert.equal(scanRule("crypto.weak-password-hash", code).length, 0);
});

/* ------------------------------------------------- config.insecure-session */

test("session: literal secret (medium) and secure:false / httpOnly:false (low)", () => {
  const code = `
var session = require("express-session");
app.use(session({
  secret: "keyboard cat",
  resave: true,
  cookie: { secure: false, httpOnly: false }
}));`;
  const f = scanRule("config.insecure-session", code);
  assert.equal(f.length, 3);
  assert.equal(f[0].severity, "medium");
  assert.equal(f[0].line, 4);
  assert.deepEqual(f.slice(1).map((x) => x.severity), ["low", "low"]);
});

test("session: cookie-session keys array of literals", () => {
  const code = `
import cookieSession from "cookie-session";
app.use(cookieSession({ name: "s", keys: ["key1", "key2"] }));`;
  assert.equal(scanRule("config.insecure-session", code).length, 1);
});

test("session: secret required from a config module whose value is a literal elsewhere in the project", () => {
  const server = `
const session = require("express-session");
const { cookieSecret } = require("./config/config");
app.use(session({ secret: cookieSecret, resave: true }));`;
  const config = `module.exports = { port: 4000, cookieSecret: "session_cookie_secret_key_here" };`;
  const { findings } = analyzeCode([
    { path: "server.js", abs: "/v/server.js", content: server, inTestCode: false, kind: "code" },
    { path: "config/env/all.js", abs: "/v/config/env/all.js", content: config, inTestCode: false, kind: "code" },
  ]);
  const f = findings.filter((x) => x.ruleId === "config.insecure-session");
  assert.equal(f.length, 1);
  assert.equal(f[0].file, "server.js");
  assert.equal(f[0].confidence, "medium");
  assert.match(f[0].evidence ?? "", /config\/env\/all\.js:1/);
});

test("session negatives: env secret, secure: true, unrelated session() call, secret from env in config", () => {
  const code = `
const session = require("express-session");
app.use(session({ secret: process.env.SESSION_SECRET, cookie: { secure: true, httpOnly: true } }));
app.use(session({ secret: [process.env.A, process.env.B] }));
function other(session) { session({ secret: "x" }); }
const s = createSession({ secret: "literal" });`;
  assert.equal(scanRule("config.insecure-session", code).length, 0);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { flowStr, scanRule } from "./helpers";

/* ----------------------------------------------------- xss.dangerous-html */

test("dangerous-html: Next.js page searchParams into dangerouslySetInnerHTML (traced, high)", () => {
  const code = `
export default async function Page({ searchParams }) {
  const { q } = await searchParams;
  const html = "<b>" + q + "</b>";
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}`;
  const f = scanRule("xss.dangerous-html", code, "app/search/page.tsx");
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "high");
  assert.equal(f[0].confidence, "high");
  assert.equal(f[0].title, "dangerouslySetInnerHTML receives searchParams.q");
  assert.equal(flowStr(f[0]), "source:2:searchParams.q > pass:3:q > pass:4:html > sink:5:dangerouslySetInnerHTML");
});

test("dangerous-html: untraced prop value is medium / medium", () => {
  const code = `
export function Post({ post }) {
  return <article dangerouslySetInnerHTML={{ __html: post.body }} />;
}`;
  const f = scanRule("xss.dangerous-html", code, "components/Post.tsx");
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "medium");
  assert.equal(f[0].confidence, "medium");
});

test("dangerous-html: innerHTML from location.hash and document.write from searchParams", () => {
  const code = `
const name = decodeURIComponent(location.hash.slice(1));
document.getElementById("hello").innerHTML = "Hello " + name;
const params = new URLSearchParams(window.location.search);
document.write(params.get("msg"));`;
  const f = scanRule("xss.dangerous-html", code, "public/app.js");
  assert.equal(f.length, 2);
  assert.ok(f.every((x) => x.severity === "high"));
  assert.equal(flowStr(f[0]), "source:2:location.hash > sink:3:innerHTML");
});

test("dangerous-html negatives: DOMPurify, literal HTML, JSON-LD script, textContent, encodeURIComponent", () => {
  const code = `
import DOMPurify from "dompurify";
export default function Page({ searchParams, data }) {
  const clean = DOMPurify.sanitize(searchParams.q);
  el.innerHTML = "";
  el.innerHTML = "<p>Loading…</p>";
  el.textContent = searchParams.q;
  el.innerHTML = encodeURIComponent(searchParams.q);
  return (
    <>
      <div dangerouslySetInnerHTML={{ __html: clean }} />
      <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(data.html) }} />
      <div dangerouslySetInnerHTML={{ __html: "<b>static</b>" }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }} />
    </>
  );
}`;
  assert.equal(scanRule("xss.dangerous-html", code, "app/page.tsx").length, 0);
});

test("dangerous-html negative: constant theme script", () => {
  const code = `
const THEME_SCRIPT = \`(function(){ document.documentElement.dataset.theme = localStorage.theme })()\`;
export function Head() { return <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />; }`;
  assert.equal(scanRule("xss.dangerous-html", code, "app/layout.tsx").length, 0);
});

/* --------------------------------------------------------- xss.reflected */

test("reflected: res.send with template containing req.query", () => {
  const code = `
app.get("/hello", (req, res) => {
  const name = req.query.name;
  res.send(\`<h1>Hello \${name}</h1>\`);
});`;
  const f = scanRule("xss.reflected", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].title, "req.query.name is echoed back into the HTML response");
  assert.equal(flowStr(f[0]), "source:3:req.query.name > sink:4:res.send(…)");
});

test("reflected: res.status().send(field) and res.write concatenation with custom param names", () => {
  const code = `
router.get("/e", function (request, reply) {
  reply.status(400).send(request.params.msg);
  reply.write("<p>" + request.query.q + "</p>");
});`;
  const f = scanRule("xss.reflected", code);
  assert.equal(f.length, 2);
});

test("reflected negatives: res.json, whole object, escaped value, text/plain, headers", () => {
  const code = `
const escapeHtml = require("escape-html");
app.get("/a", (req, res) => res.json({ q: req.query.q }));
app.get("/b", (req, res) => res.send(req.body));
app.get("/c", (req, res) => res.send("<h1>" + escapeHtml(req.query.q) + "</h1>"));
app.get("/d", (req, res) => { res.type("text/plain"); res.send("You searched " + req.query.q); });
app.get("/e", (req, res) => res.send("UA: " + req.headers["user-agent"]));
app.get("/f", (req, res) => res.send("Count: " + parseInt(req.query.n, 10)));`;
  assert.equal(scanRule("xss.reflected", code).length, 0);
});

/* --------------------------------------------------------- redirect.open */

test("redirect: res.redirect(req.query.url) (NodeGoat /learn)", () => {
  const code = `
app.get("/learn", isLoggedIn, (req, res) => {
  return res.redirect(req.query.url);
});`;
  const f = scanRule("redirect.open", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "medium");
  assert.equal(flowStr(f[0]), "source:3:req.query.url > sink:3:res.redirect(…)");
});

test("redirect: Next redirect() and NextResponse.redirect(new URL(next, req.url))", () => {
  const code = `
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
export async function GET(request) {
  const next = request.nextUrl.searchParams.get("next");
  if (!next) redirect(request.nextUrl.searchParams.get("to"));
  return NextResponse.redirect(new URL(next, request.url));
}`;
  const f = scanRule("redirect.open", code, "app/auth/callback/route.ts");
  assert.equal(f.length, 2);
  assert.equal(flowStr(f[1]), "source:5:request.nextUrl.searchParams.get(\"next\") > sink:7:NextResponse.redirect(…)");
});

test("redirect: allow-list check lowers confidence", () => {
  const code = `
app.get("/go", (req, res) => {
  const to = req.query.to;
  if (allowed.includes(to)) res.redirect(to);
});`;
  const f = scanRule("redirect.open", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].confidence, "medium");
});

test("redirect negatives: fixed path prefix, fixed host, constant, Host header, new URL with constant path", () => {
  const code = `
import { NextResponse } from "next/server";
app.get("/a", (req, res) => res.redirect("/profile/" + req.params.id));
app.get("/b", (req, res) => res.redirect(\`https://example.com/search?q=\${req.query.q}\`));
app.get("/c", (req, res) => res.redirect("/login"));
app.get("/d", (req, res) => res.redirect("https://" + req.headers.host + req.url));
app.get("/e", (req, res) => res.redirect(301, "/search?q=" + encodeURIComponent(req.query.q)));
export function middleware(request) { return NextResponse.redirect(new URL("/login", request.url)); }`;
  assert.equal(scanRule("redirect.open", code).length, 0);
});

/* -------------------------------------------------------- path.traversal */

test("path: fs.readFile with path.join of req.params", () => {
  const code = `
const fs = require("fs");
const path = require("path");
app.get("/files/:name", (req, res) => {
  const p = path.join(__dirname, "uploads", req.params.name);
  fs.readFile(p, (err, data) => res.send(data));
});`;
  const f = scanRule("path.traversal", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].title, "File path built from req.params.name");
  assert.equal(flowStr(f[0]), "source:5:req.params.name > sink:6:fs.readFile()");
});

test("path: res.sendFile / res.download and fs/promises named import", () => {
  const code = `
import { readFile } from "fs/promises";
app.get("/d", async (req, res) => {
  res.download("./reports/" + req.query.file);
  res.sendFile(req.query.f);
  const data = await readFile(\`./data/\${req.query.name}.json\`, "utf8");
});`;
  const f = scanRule("path.traversal", code);
  assert.equal(f.length, 3);
});

test("path negatives: basename, startsWith containment check, sendFile with root, literal path, unrelated readFile", () => {
  const code = `
const fs = require("fs");
const path = require("path");
app.get("/a", (req, res) => fs.readFile(path.join("uploads", path.basename(req.params.n)), () => {}));
app.get("/b", (req, res) => {
  const full = path.resolve(BASE, req.query.p);
  if (!full.startsWith(BASE)) return res.sendStatus(403);
  fs.createReadStream(full).pipe(res);
});
app.get("/c", (req, res) => res.sendFile(req.params.f, { root: path.join(__dirname, "public") }));
app.get("/d", (req, res) => fs.readFileSync("./config.json"));
app.get("/e", (req, res) => editor.readFile(req.query.x));`;
  assert.equal(scanRule("path.traversal", code).length, 0);
});

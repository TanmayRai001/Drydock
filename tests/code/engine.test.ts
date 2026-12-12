import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeCode, detectCode } from "../../src/engine/detectors/code";
import { CODE_RULES } from "../../src/engine/rules/catalog-code";
import type { SourceFile } from "../../src/engine/types";
import { flowStr, scan, scanRule } from "./helpers";

const file = (path: string, content: string, kind: SourceFile["kind"] = "code"): SourceFile => ({
  path, abs: `/v/${path}`, content, inTestCode: /test/.test(path), kind,
});

/* --------------------------------------------------------- sources */

test("source: Next.js route handler context params (ctx.params and destructured { params })", () => {
  const code = `
export async function GET(_req: NextRequest, ctx: RouteContext<'/users/[id]'>) {
  const { id } = await ctx.params;
  return Response.json(await db.query(\`SELECT * FROM users WHERE id = '\${id}'\`));
}
export async function DELETE(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  await db.execute("DELETE FROM posts WHERE slug = '" + slug + "'");
}`;
  const f = scanRule("inject.sql", code, "app/api/users/[id]/route.ts");
  assert.equal(f.length, 2);
  assert.equal(flowStr(f[0]), "source:3:ctx.params.id > sink:4:db.query(…)");
  assert.equal(flowStr(f[1]), "source:6:params.slug > pass:7:slug > sink:8:db.execute(…)");
});

test("source: page props via props.params (PageProps helper)", () => {
  const code = `
export default async function Page(props: PageProps<'/blog/[slug]'>) {
  const { slug } = await props.params;
  const html = await render(slug);
  return <div dangerouslySetInnerHTML={{ __html: "<h1>" + slug + "</h1>" }} />;
}`;
  const f = scanRule("xss.dangerous-html", code, "app/blog/[slug]/page.tsx");
  assert.equal(f.length, 1);
  assert.equal(f[0].confidence, "high");
});

test("source: request.json() in a route handler and formData in a server action", () => {
  const code = `
"use server";
import { exec } from "child_process";
export async function createThumb(formData: FormData) {
  const name = formData.get("name");
  exec("convert " + name + " thumb.png");
}`;
  const f = scanRule("inject.command", code, "app/actions.ts");
  assert.equal(f.length, 1);
  assert.equal(flowStr(f[0]), "source:4:formData (server action argument) > pass:5:name > sink:6:exec(…)");
  const route = `
export async function POST(request: Request) {
  const body = await request.json();
  return Response.json(await User.find(body));
}`;
  const g = scanRule("inject.nosql", route, "app/api/users/route.ts");
  assert.equal(g.length, 1);
  assert.match(flowStr(g[0]), /^source:3:.*request\.json\(\) > sink:4:User\.find/);
});

test("source: Koa ctx.request.body / ctx.query and ctx.body reflection", () => {
  const code = `
router.get("/s", async (ctx) => {
  const q = ctx.query.q;
  ctx.body = \`<p>Results for \${q}</p>\`;
  await knex.raw("select * from t where name = '" + ctx.request.body.name + "'");
});`;
  assert.equal(scanRule("xss.reflected", code).length, 1);
  assert.equal(scanRule("inject.sql", code).length, 1);
});

test("source: serverless event.body via JSON.parse", () => {
  const code = `
export const handler = async (event) => {
  const { id } = JSON.parse(event.body);
  await client.query("SELECT * FROM t WHERE id = " + id);
};`;
  const f = scanRule("inject.sql", code, "functions/get.js");
  assert.equal(f.length, 1);
  assert.equal(flowStr(f[0]), "source:3:event.body.id > sink:4:client.query(…)");
});

test("source: typed Express handler with destructured request, returned from a factory", () => {
  const code = `
import { type Request, type Response } from "express";
export function performRedirect () {
  return ({ query }: Request, res: Response) => {
    const toUrl: string = query.to as string;
    res.redirect(toUrl);
  };
}`;
  const f = scanRule("redirect.open", code, "routes/redirect.ts");
  assert.equal(f.length, 1);
  assert.equal(flowStr(f[0]), "source:4:req.query.to > pass:5:toUrl > sink:6:res.redirect(…)");
});

test("source: handler params with non-standard names when passed to app.post", () => {
  const code = `
app.post("/run", auth, function (r, s) {
  s.send("<pre>" + r.body.text + "</pre>");
});`;
  assert.equal(scanRule("xss.reflected", code).length, 1);
});

test("taint does not leak into a nested function that shadows the name", () => {
  const code = `
app.get("/a", (req, res) => {
  const id = req.query.id;
  rows.forEach((id) => db.query("SELECT * FROM t WHERE id = " + id));
});`;
  const f = scanRule("inject.sql", code);
  assert.equal(f.length, 1);
  assert.equal(f[0].confidence, "medium"); // untraced: the inner id is a callback parameter
});

test("taint flows into callbacks that close over a tainted variable", () => {
  const code = `
app.get("/a", (req, res) => {
  const name = req.query.name;
  getConn((err, conn) => {
    conn.query(\`SELECT * FROM t WHERE name = '\${name}'\`);
  });
});`;
  const f = scanRule("inject.sql", code);
  assert.equal(f.length, 1);
  assert.equal(flowStr(f[0]), "source:3:req.query.name > sink:5:conn.query(…)");
});

test("compound assignment (+=) builds a tainted query", () => {
  const code = `
app.get("/a", (req, res) => {
  let sql = "SELECT * FROM t WHERE 1=1";
  if (req.query.name) sql += " AND name = '" + req.query.name + "'";
  db.query(sql);
});`;
  const f = scanRule("inject.sql", code);
  assert.equal(f.length, 1);
  // the source appears in the += statement itself, whose line is the source step
  assert.equal(flowStr(f[0]), "source:4:req.query.name > sink:5:db.query(…)");
});

/* --------------------------------------------------------- engine */

test("parser: TypeScript with decorators, JSX in .jsx, CommonJS .cjs, ESM .mjs all parse", () => {
  const files = [
    file("src/a.ts", `@Controller() class A { @Get() find(@Query() q: string) { return eval(q as any); } }`),
    file("src/b.jsx", `export const B = ({ html }) => <div dangerouslySetInnerHTML={{ __html: html }} />;`),
    file("src/c.cjs", `const { exec } = require("child_process"); module.exports = (x) => exec(\`ls \${x}\`);`),
    file("src/d.mjs", `import vm from "node:vm"; export const run = (code) => vm.runInNewContext(code);`),
  ];
  const { findings, stats } = analyzeCode(files);
  assert.equal(stats.filesAnalyzed, 4);
  assert.deepEqual([...new Set(findings.map((f) => f.ruleId))].sort(), ["inject.code", "inject.command", "xss.dangerous-html"]);
});

test("parser: broken files, minified bundles, huge files, vendor dirs and non-code kinds are skipped without crashing", () => {
  const minified = "var a=1;".repeat(2000) + "eval(x)";
  const files = [
    file("src/broken.js", `function ( { eval(req.query.x) `),
    file("public/app.min.js", `eval(location.hash)`),
    file("src/bundle.js", minified),
    file("src/huge.js", "// x\n".repeat(80000) + "eval(y)"),
    file(".env", `SECRET=eval(x)`, "env"),
    file("config.json", `{"a": "eval(x)"}`, "config"),
    file("vendor/lib.js", `eval(x)`),
  ];
  const { findings, stats } = analyzeCode(files);
  assert.equal(stats.filesAnalyzed + Object.values(stats.filesSkipped).reduce((a, b) => a + b, 0), 5); // five code files; .env and config.json are not code
  assert.equal(stats.filesSkipped.minified, 1);
  assert.equal(stats.filesSkipped["too-large"], 1);
  assert.equal(stats.filesSkipped.vendor, 2);
  // the broken file is recovered by errorRecovery or skipped; either way no crash and nothing from skipped files
  assert.ok(findings.every((f) => f.file === "src/broken.js"));
});

test("detectCode only uses ctx.files with kind === 'code'", async () => {
  const ctx = {
    root: "/v",
    hasGit: false,
    historyDepth: 0,
    files: [file("server.key", "eval(req.query.x)", "config"), file("a.js", "app.get('/', (req, res) => eval(req.query.x));")],
  };
  const out = await detectCode(ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0].file, "a.js");
});

test("findings carry ids, snippets, inTestCode, and are not duplicated", () => {
  const code = `app.get("/", (req, res) => { res.redirect(req.query.u); });`;
  const a = scan(code, "src/r.js");
  const b = scan(code, "src/r.js");
  assert.equal(a.length, 1);
  assert.equal(a[0].id, b[0].id);
  assert.equal(a[0].id.length, 12);
  assert.ok(a[0].snippet.some((l) => l.hit && l.n === 1));
  assert.equal(a[0].inTestCode, false);
  assert.equal(scan(code, "tests/r.test.js")[0].inTestCode, true);
});

test("every flow step has a real line and its code is that line, trimmed to 120 chars", () => {
  const long = "x".repeat(200);
  const code = `app.get("/", (req, res) => {\n  const v = req.query.v; // ${long}\n  db.query("SELECT * FROM t WHERE a = '" + v + "'");\n});`;
  const [f] = scanRule("inject.sql", code);
  const lines = code.split("\n");
  for (const s of f.flow!) {
    assert.ok(s.code.length <= 120);
    assert.ok(lines[s.line - 1].trim().startsWith(s.code.replace(/…$/, "")));
  }
});

test("catalog: every rule the detector can emit has complete plain-English info", () => {
  const ids = ["inject.sql", "inject.nosql", "inject.command", "inject.code", "xss.dangerous-html", "xss.reflected",
    "redirect.open", "path.traversal", "auth.jwt", "config.cors", "crypto.weak-password-hash", "config.insecure-session"];
  for (const id of ids) {
    const r = CODE_RULES.find((x) => x.id === id);
    assert.ok(r, id);
    for (const k of ["title", "blastRadius", "why", "fix", "family"] as const) assert.ok(r[k].length > 10 || k === "family", `${id}.${k}`);
    assert.match(r.cwe, /^CWE-\d+$/);
  }
  assert.equal(CODE_RULES.length, ids.length);
});

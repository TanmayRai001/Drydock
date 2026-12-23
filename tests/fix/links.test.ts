/** Redirect fixes must not break the app's own links; eval fixes must not turn "" into 0. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { analyzeCode } from "../../src/engine/detectors/code";
import { attachFixes } from "../../src/engine/fix";
import { redirectLinks, type TextFile } from "../../src/engine/fix/links";
import { scanDirectory } from "../../src/engine/scan";
import { apply, file, fixed } from "./helpers";

const KHAN = "https://www.khanacademy.org/economics/v/iras";
const ROUTE = `const app = require("express")();
app.get("/learn", (req, res) => {
  return res.redirect(req.query.url);
});
`;
const page = (content: string, p = "views/layout.html"): TextFile => ({ path: p, content });
const fixWith = (code: string, markup: TextFile[]) => {
  const f = file(code);
  return attachFixes([f], analyzeCode([f]).findings, { markup }).find((x) => x.ruleId === "redirect.open")!;
};
/** Runs the patched handler with a query and returns where it redirects. The code is our own sample. */
const go = (code: string, url: unknown): string => {
  let handler: (req: unknown, res: unknown) => void = () => {};
  let to = "";
  const app = { get: (_p: string, h: typeof handler) => (handler = h) };
  new Function("require", code)(() => () => app);
  handler({ query: { url } }, { redirect: (u: string) => (to = u) });
  return to;
};

describe("redirect fix keeps the app's own links", () => {
  it("allows exactly the address the app links to, and still blocks everything else", () => {
    const f = fixWith(ROUTE, [page(`<ul>\n<li><a id="x" target="_blank" href="/learn?url=${KHAN}">Learn</a>`)]);
    assert.equal(f.patch?.verification.verified, true);
    const out = apply(ROUTE, f);
    assert.equal(go(out, KHAN), KHAN);
    assert.equal(go(out, "/profile"), "/profile");
    for (const bad of ["https://evil.example", `${KHAN}.evil.example`, `${KHAN}/../x`, "//evil.example", "/\\evil.example", undefined, ["https://evil.example"]]) {
      assert.equal(go(out, bad), "/", String(bad));
    }
    assert.match(f.patch!.followUps.join(" "), /views\/layout\.html:2/);
  });

  it("lists several addresses, once each, and handles encoded links and a variable target", () => {
    const two = [page(`<a href="/learn?url=${encodeURIComponent(KHAN)}">a</a><a href='/learn?x=1&amp;url=https://b.example/q'>b</a><a href="/learn?url=${KHAN}">c</a>`)];
    const code = ROUTE.replace("  return res.redirect(req.query.url);", "  const url = req.query.url;\n  return res.redirect(url);");
    const f = fixWith(code, two);
    const out = apply(code, f);
    assert.equal(go(out, KHAN), KHAN);
    assert.equal(go(out, "https://b.example/q"), "https://b.example/q");
    assert.equal(go(out, "https://evil.example"), "/");
    assert.equal(out.split(KHAN).length - 1, 1);
  });

  it("never allows an address that is only text, a comment, or another site's link", () => {
    const evil = "https://evil.example/x";
    const pages = [
      `<code>/learn?url=${evil}</code>`,
      `<code>&lt;a href="/learn?url=${evil}"&gt;</code>`,
      `<!-- <a href="/learn?url=${evil}">old</a> -->`,
      `<a href="https://other.example/learn?url=${evil}">x</a>`,
      `<a href="//other.example/learn?url=${evil}">x</a>`,
      `<a href="/learn?url=https://user:pw@evil.example/">x</a>`,
      `<a href="/learn?url=javascript:alert(1)">x</a>`,
      `<a href="/other?url=${evil}">x</a>`,
    ];
    for (const p of pages) {
      const r = redirectLinks("/learn", "url", [page(p)]);
      assert.deepEqual(r.allowed, [], p);
      assert.ok(!apply(ROUTE, fixWith(ROUTE, [page(p)])).includes("evil.example/x"), p);
    }
  });

  it("warns, naming the place, when a link's address is built from a variable or the route is unknown", () => {
    for (const p of [`<a href="/learn?url={{ item.url }}">x</a>`, `<a href="/learn?url=<%= u %>">x</a>`, "<a href={`/learn?url=${u}`}>x</a>"]) {
      const f = fixWith(ROUTE, [page("\n" + p)]);
      assert.equal(f.patch?.verification.verified, true);
      assert.match(f.patch!.followUps.join(" "), /may break a link: views\/layout\.html:2/, p);
    }
    const loose = redirectLinks(null, "url", [page(`<a href="/learn?url=${KHAN}">x</a>`)]);
    assert.deepEqual([loose.allowed.length, loose.unclear.length], [0, 1]);
    const [plain] = fixed(ROUTE, "redirect.open");
    assert.match(plain.patch!.followUps[0], /will now go to "\/"/);
  });

  it("gives no patch when the app links to many outside addresses", () => {
    const many = Array.from({ length: 11 }, (_, i) => `<a href="/learn?url=https://s${i}.example/">x</a>`).join("\n");
    assert.equal(fixWith(ROUTE, [page(many)]).patch, undefined);
  });

  it("reads templates during a real scan, without following symlinks", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "links-"));
    const outside = mkdtempSync(path.join(tmpdir(), "links-out-"));
    try {
      mkdirSync(path.join(dir, "views"));
      writeFileSync(path.join(dir, "app.js"), ROUTE);
      writeFileSync(path.join(dir, "views", "a.html"), `<a href="/learn?url=${KHAN}">x</a>`);
      writeFileSync(path.join(outside, "b.html"), `<a href="/learn?url=https://outside.example/">x</a>`);
      symlinkSync(path.join(outside, "b.html"), path.join(dir, "views", "b.html"));
      const r = await scanDirectory(dir);
      const p = r.findings.find((f) => f.ruleId === "redirect.open")!.patch!;
      assert.ok(p.after.includes(KHAN));
      assert.ok(!p.after.includes("outside.example"));
      assert.equal(r.stats.filesScanned, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("stays fast on hostile templates", () => {
    const hostile = ["<!--x-->".repeat(32_000), "<a href=" + " ".repeat(250_000), '/learn?url=https://a.example" '.repeat(8_000), "?".repeat(250_000), "<a ".repeat(80_000) + "url="];
    const t0 = Date.now();
    for (const h of hostile) for (const r of ["/learn", "/:a/:b/:c", "/", null]) redirectLinks(r, "url", [page(h + " url=")]);
    assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
  });
});

describe("allow-list detection stays strict", () => {
  const flagged = (expr: string) => analyzeCode([file(`const ok = ["https://a.example"];\napp.get("/r", (req, res) => {\n  const to = String(req.query.to);\n  res.redirect(${expr});\n});\n`)]).findings.some((f) => f.ruleId === "redirect.open");
  it("accepts only an || where every part checks the same value", () => {
    assert.equal(flagged(`ok.includes(to) || /^\\/(?!\\/)/.test(to) ? to : "/"`), false);
    assert.equal(flagged(`ok.includes(to) || true ? to : "/"`), true);
    assert.equal(flagged(`ok.includes(to) || req.query.force ? to : "/"`), true);
    assert.equal(flagged(`ok.includes(req.query.other) || ok.includes(to) ? to : "/"`), true);
    assert.equal(flagged(`!ok.includes(to) ? to : "/"`), true);
  });
});

describe("eval fix rejects empty values", () => {
  it("matches what the old isNaN check did with an empty box", () => {
    const code = `app.post("/c", (req, res) => {\n  const preTax = eval(req.body.preTax);\n  if (isNaN(preTax)) return res.status(400).end();\n  res.json({ preTax });\n});\n`;
    const [f] = fixed(code, "inject.code");
    const expr = /const preTax = (.*);/.exec(apply(code, f))![1];
    const read = (v: unknown) => new Function("req", `return ${expr}`)({ body: { preTax: v } });
    for (const [v, want] of [["7", 7], ["0", 0], [0, 0], [" 8 ", 8], ["2.5", 2.5], ["-1", -1]] as const) assert.equal(read(v), want);
    for (const v of ["", "   ", undefined, null, "abc", "1+2", "5;x()", [""]]) assert.ok(Number.isNaN(read(v)), JSON.stringify(v));
  });
});

/**
 * Review 2: a "verified" patch must not be wrong in a dangerous way. Verification proves the
 * rule no longer fires; these tests check that what the templates write actually blocks the
 * attack, including bypasses the rules themselves don't model.
 *
 * The regular expressions and checks below are the ones the templates generate (taken from
 * the patch text). Nothing from a scanned repository is executed.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { apply, file, fixed } from "../fix/helpers";

/** The redirect regex literal the template wrote, as a RegExp. */
function redirectRegex(after: string): RegExp {
  const m = /res\.redirect\((\/\^.*\/)\.test\(/.exec(after);
  assert.ok(m, `no regex in: ${after}`);
  const lit = m[1];
  return new RegExp(lit.slice(1, -1));
}

describe("review2: redirect.open patch", () => {
  const code = `app.get("/learn", (req, res) => {
  return res.redirect(req.query.url);
});
`;
  it("only lets same-site paths through, including tab/newline tricks browsers strip", () => {
    const [f] = fixed(code, "redirect.open");
    assert.equal(f.patch?.verification.verified, true);
    const re = redirectRegex(f.patch!.after);
    for (const ok of ["/", "/account", "/a/b?c=d#e", "/%2F%2Fevil.example", "/café"]) assert.equal(re.test(ok), true, `allows ${JSON.stringify(ok)}`);
    for (const bad of [
      "//evil.example",
      "/\\evil.example",
      "\\/evil.example",
      "/\t/evil.example", // browsers delete tabs and newlines: becomes //evil.example
      "/\n/evil.example",
      "/\r\n/evil.example",
      "/ /evil.example",
      "/\u0000/evil.example",
      "/a\n//evil.example",
      "https://evil.example",
      "http:/evil.example",
      "javascript:alert(1)",
      "evil.example",
      "",
    ]) {
      assert.equal(re.test(bad), false, `blocks ${JSON.stringify(bad)}`);
    }
    // "/%2F%2Fevil.example" stays a path on this site: browsers don't decode %2F into the host.
    assert.equal(new URL("/%2F%2Fevil.example", "https://app.example").host, "app.example");
  });

  it("always redirects to a string (a repeated query parameter becomes an array)", () => {
    const named = `app.get("/r", (req, res) => {
  const next = req.query.next;
  res.redirect(next);
});
`;
    const [f] = fixed(named, "redirect.open");
    assert.equal(f.patch?.verification.verified, true);
    assert.match(f.patch!.after, /\.test\(String\(next\)\) \? String\(next\) : "\/"/);
    const [g] = fixed(code, "redirect.open");
    assert.match(g.patch!.after, /const redirectTarget = String\(req\.query\.url\);/);
  });

  it("is linear on long input (no ReDoS in the generated check)", () => {
    const [f] = fixed(code, "redirect.open");
    const re = redirectRegex(f.patch!.after);
    const started = Date.now();
    re.test("/" + "a".repeat(2_000_000) + "\t");
    assert.ok(Date.now() - started < 500);
  });
});

describe("review2: path.traversal patch", () => {
  const code = `const fs = require("fs");
const path = require("path");
app.get("/file", (req, res) => {
  res.send(fs.readFileSync(path.join(__dirname, "files", req.query.name)));
});
`;
  it("writes a separator-anchored check, so /base-evil does not pass as /base", () => {
    const [f] = fixed(code, "path.traversal");
    assert.equal(f.patch?.verification.verified, true);
    const out = apply(code, f);
    assert.match(out, /const baseDir = path\.resolve\(__dirname, "files"\);/);
    assert.match(out, /const filePath = path\.resolve\(baseDir, path\.basename\(String\(req\.query\.name\)\)\);/);
    assert.match(out, /if \(!filePath\.startsWith\(baseDir \+ path\.sep\)\) return res\.status\(400\)/);
    assert.match(out, /fs\.readFileSync\(filePath\)/);
  });

  it("the generated check refuses traversal, absolute paths and empty names", () => {
    // The same three lines the template writes, evaluated with Node's path module.
    const check = (name: unknown) => {
      const baseDir = path.resolve("/srv/app", "files");
      const filePath = path.resolve(baseDir, path.basename(String(name)));
      return filePath.startsWith(baseDir + path.sep) ? filePath : null;
    };
    assert.equal(check("report.pdf"), path.resolve("/srv/app/files", "report.pdf"));
    for (const bad of ["", ".", ".."]) assert.equal(check(bad), null, JSON.stringify(bad));
    for (const sneaky of ["../../etc/passwd", "/etc/passwd", "a/../../../etc/passwd", "../files-evil/x", ["..", "x"]]) {
      const r = check(sneaky);
      assert.ok(r === null || path.dirname(r) === path.resolve("/srv/app/files"), `${JSON.stringify(sneaky)} -> ${r}`);
    }
  });
});

describe("review2: inject.sql patch", () => {
  const shapes: [string, string][] = [
    ["template", "pool.query(`SELECT * FROM t WHERE id = ${req.query.id} AND n = '${req.query.n}'`)"],
    ["concatenation", 'pool.query("SELECT * FROM t WHERE id = " + req.query.id + " AND n = \'" + req.query.n + "\'")'],
    ["LIKE wildcard", "pool.query(`SELECT * FROM t WHERE n LIKE '%${req.query.n}%'`)"],
  ];
  for (const [name, call] of shapes) {
    it(`${name}: the SQL text no longer contains the user value`, () => {
      const code = `const { Pool } = require("pg");
const pool = new Pool();
app.get("/t", async (req, res) => {
  const rows = await ${call};
  res.json(rows);
});
`;
      const [f] = fixed(code, "inject.sql");
      assert.equal(f.patch?.verification.verified, true, name);
      const line = apply(code, f).split("\n").find((l) => l.includes("pool.query("))!;
      const sqlArg = /pool\.query\((`[^`]*`|"[^"]*"|'[^']*')/.exec(line)?.[1];
      assert.ok(sqlArg, line);
      assert.ok(!sqlArg.includes("${") && !sqlArg.includes("req."), `SQL text still holds a value: ${line}`);
      assert.match(line, /\$1/);
      assert.match(line, /, \[/);
    });
  }

  it("declines (no patch) when a value is an identifier or the SQL already has placeholders", () => {
    const code = `const { Pool } = require("pg");
const pool = new Pool();
app.get("/t", async (req, res) => {
  const a = await pool.query(\`SELECT * FROM t ORDER BY \${req.query.col}\`);
  res.json(a);
});
`;
    const [f] = fixed(code, "inject.sql");
    assert.equal(f.patch, undefined);
  });
});

describe("review2: xss patches", () => {
  it("the escape helper escapes quotes as well as < > &", () => {
    const code = `const express = require("express");
const app = express();
app.get("/hi", (req, res) => {
  res.send("<a title='" + req.query.t + "'>hi</a>");
});
`;
    const [f] = fixed(code, "xss.reflected");
    assert.equal(f.patch?.verification.verified, true);
    const out = apply(code, f);
    for (const pair of ['"&": "&amp;"', '"<": "&lt;"', '">": "&gt;"', `'"': "&quot;"`, `"'": "&#39;"`]) assert.ok(out.includes(pair), pair);
    assert.match(out, /\/\[&<>"'\]\/g/);
  });

  it("uses isomorphic-dompurify in projects that render on the server (Next.js)", () => {
    // Plain DOMPurify has no sanitize() without a browser window, so a server render would crash.
    const code = `export function NoteBody({ note }) {
  return <article dangerouslySetInnerHTML={{ __html: note.body_html }} />;
}
`;
    const pkg = file(JSON.stringify({ dependencies: { next: "15", react: "19" } }), "package.json");
    const [f] = fixed(code, "xss.dangerous-html", "components/NoteBody.jsx", [{ ...pkg, kind: "config" }]);
    assert.equal(f.patch?.verification.verified, true);
    assert.match(f.patch!.after, /import DOMPurify from "isomorphic-dompurify";/);
    assert.match(f.patch!.followUps[0], /npm install isomorphic-dompurify/);
  });
});

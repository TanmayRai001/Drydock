/** Combining patches: fixes on neighbouring lines go together, fixes to the same line don't. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { combinedPatchText, overlaps } from "../../src/components/fix/diff";
import { knownLines } from "../../src/components/fix/lib";
import nodegoat from "../../src/data/examples/nodegoat.json";
import { lineEdits, mergePatches } from "../../src/engine/fix/merge";
import { attachFixes } from "../../src/engine/fix";
import { recheckFile } from "../../src/engine/fix/recheck";
import { analyzeCode } from "../../src/engine/detectors/code";
import type { Finding, SourceFile } from "../../src/engine/types";
import { applyPatchesToFile } from "../../src/server/github/apply";
import { validateFixPrBody, type ValidPatch } from "../../src/server/github/validate";
import { makePatch, requestBody } from "../github/helpers";

const src = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
/** A patch whose region is line `n` plus 3 context lines each side, as the engine makes them. */
function patch(n: number, to: string[], file = "a.js", lines = src) {
  const lo = Math.max(1, n - 3);
  const hi = Math.min(lines.length, n + 3);
  const before = lines.slice(lo - 1, hi);
  const after = before.flatMap((t, i) => (lo + i === n ? to : [t]));
  return { file, startLine: lo, endLine: hi, before: before.join("\n"), after: after.join("\n") };
}

function gitApply(text: string, name: string, content: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "merge-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
    writeFileSync(path.join(dir, "x.patch"), text);
    execFileSync("git", ["-c", "core.autocrlf=false", "apply", "x.patch"], { cwd: dir, stdio: "pipe" });
    return readFileSync(path.join(dir, name), "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("merge: only the lines a patch changes can conflict", () => {
  it("reduces a region to its changed lines", () => {
    assert.deepEqual(lineEdits(patch(10, ["ten"])), [{ start: 10, end: 11, lines: ["ten"] }]);
    assert.deepEqual(lineEdits(patch(10, [])), [{ start: 10, end: 11, lines: [] }]);
    assert.deepEqual(lineEdits(patch(10, ["line 10", "new"])), [{ start: 11, end: 11, lines: ["new"] }]);
  });

  it("merges neighbours in any order, and applies like the edits made by hand", () => {
    const ps = [patch(12, []), patch(10, ["ten", "ten b"]), patch(11, ["eleven"]), patch(20, ["twenty"])];
    const { text, included, skipped } = combinedPatchText(ps.map((p) => ({ patch: p })));
    assert.equal(included.length, 4);
    assert.equal(skipped.length, 0);
    const want = src.flatMap((t, i) => ({ 10: ["ten", "ten b"], 11: ["eleven"], 12: [], 20: ["twenty"] })[i + 1] ?? [t]);
    assert.equal(gitApply(text, "a.js", src.join("\n") + "\n"), want.join("\n") + "\n");
  });

  it("still refuses two changes to the same line, and never applies half of a patch", () => {
    const a = patch(10, ["ten"]);
    const b = { ...patch(10, ["TEN"]), after: patch(10, ["TEN"]).after.replace("line 13", "thirteen") };
    assert.ok(overlaps(a, b));
    const { text, skipped } = combinedPatchText([{ patch: a }, { patch: b }]);
    assert.deepEqual(skipped, [b]);
    assert.ok(!text.includes("thirteen"));
    assert.ok(!overlaps(a, { ...b, file: "other.js" }));
  });

  it("makes a shared import once, keeps two different imports, and refuses other insertions at one spot", () => {
    const add = (line: string) => patch(2, ["line 2", line]);
    const same = mergePatches([add('import a from "a";'), add('import a from "a";')], (p) => p);
    assert.equal(same.edits.length, 1);
    assert.equal(same.edits[0].owners.length, 2);
    assert.equal(mergePatches([add('import a from "a";'), add('import b from "b";')], (p) => p).skipped.length, 0);
    assert.equal(mergePatches([add("one();"), add("two();")], (p) => p).skipped.length, 1);
  });

  it("refuses neighbours that declare the same new variable", () => {
    const a = patch(10, ["const target = clean(x);", "go(target);"]);
    const b = patch(12, ["const target = clean(y);", "go(target);"]);
    assert.ok(overlaps(a, b));
    assert.ok(!overlaps(a, patch(12, ["const other = clean(y);", "go(other);"])));
  });
});

describe("merge: the stored NodeGoat report", () => {
  const fixes = (nodegoat.findings as unknown as Finding[]).filter((f) => f.patch?.verification.verified);

  it("puts every verified fix in the download (3 of 5 before)", () => {
    const { text, included, skipped } = combinedPatchText(fixes.map((f) => ({ patch: f.patch! })));
    assert.equal(fixes.length, 5);
    assert.equal(included.length, 5);
    assert.equal(skipped.length, 0);
    assert.equal(text.match(/^\+.*Number\(String\(req\.body\./gm)?.length, 3);
    assert.ok(!/^\+.*eval\(/m.test(text));
  });
});

const EVALS = `const express = require("express");
const app = express();
app.post("/c", (req, res) => {
  const preTax = eval(req.body.preTax);
  const afterTax = eval(req.body.afterTax);
  const roth = eval(req.body.roth);
  if (isNaN(preTax) || isNaN(afterTax) || isNaN(roth)) return res.status(400).end();
  res.json({ sum: preTax + afterTax + roth });
});
`;

describe("merge: Fix PR on neighbouring lines", () => {
  const file: SourceFile = { path: "server/c.js", abs: "", content: EVALS, inTestCode: false, kind: "code" };
  const found = attachFixes([file], analyzeCode([file]).findings);
  const patches = found.filter((f) => f.patch?.verification.verified).map((f) => ({ ...makePatch({}), ...f.patch!, ruleId: f.ruleId }));

  const run = (list: typeof patches) => {
    const v = validateFixPrBody(requestBody({ patches: list }));
    assert.ok(v.ok, v.ok ? "" : v.message);
    const ps: ValidPatch[] = v.input.patches;
    const applied = applyPatchesToFile(EVALS, file.path, ps);
    assert.ok(applied.ok, applied.ok ? "" : applied.reason);
    const targets = ps.map((p) => {
      const pl = applied.placements.find((x) => x.findingId === p.findingId)!;
      return { id: p.findingId, ruleId: p.ruleId, ...pl };
    });
    return { content: applied.content, check: recheckFile(file.path, EVALS, applied.content, targets), targets };
  };

  it("accepts all three together", () => {
    assert.equal(patches.length, 3);
    const r = run(patches);
    assert.deepEqual(r.check, { ok: true });
    assert.ok(!r.content.includes("eval("));
  });

  it("accepts each one alone, although its context still shows the others", () => {
    assert.equal(patches.length, 3);
    for (const p of patches) {
      const r = run([p]);
      assert.deepEqual(r.check, { ok: true });
      assert.equal(r.content.match(/eval\(/g)?.length, 2);
    }
  });

  it("still rejects a patch that doesn't remove its finding", () => {
    const fake = { ...patches[1], after: patches[1].before.replace("eval(req.body.afterTax);", "eval(req.body.afterTax); /* fixed */") };
    assert.equal(run([fake]).check.ok, false);
    const swap = { ...patches[1], after: patches[1].before.replace("req.body.afterTax", "req.query.zzz") };
    assert.equal(run([swap]).check.ok, false);
    // Changing only a neighbouring line doesn't count as fixing the finding in the context.
    assert.ok(patches[1].before.includes("return res.status(400).end()"));
    const aside = { ...patches[1], after: patches[1].before.replace("return res.status(400).end()", "return res.sendStatus(400)") };
    assert.equal(run([aside]).check.ok, false);
  });
});

describe("merge: edges of files and regions", () => {
  const file = (content: string): SourceFile => ({ path: "server/c.js", abs: "", content, inTestCode: false, kind: "code" });
  const fixed = (content: string) => attachFixes([file(content)], analyzeCode([file(content)]).findings).filter((f) => f.patch);

  it("a fix on the last line of a file applies, with or without a report from an older version", () => {
    const code = `const app = require("express")();\napp.get("/go", (req, res) => {\n  res.redirect(req.query.url);\n});\n`;
    const [f] = fixed(code);
    assert.ok(f.snippet.every((l) => l.n <= 4), "the final newline is not a fifth line");
    const known = knownLines(f);
    for (const k of [known, new Map([...known, [5, ""]])]) {
      const out = gitApply(combinedPatchText([{ patch: f.patch!, known: k }]).text, "server/c.js", code);
      assert.ok(!out.includes("res.redirect(req.query.url)"));
    }
  });

  it("Fix PR accepts a region that ends in a blank line, and keeps that line", () => {
    const code = EVALS.replace("app.post(", "app.use(express.json());\n\napp.post(").replace("  if (isNaN", "\n  if (isNaN");
    const f = fixed(code).find((x) => x.patch!.before.endsWith("\n"))!;
    assert.ok(f, "sample must have a region ending in a blank line");
    const v = validateFixPrBody(requestBody({ patches: [{ ...makePatch({}), ...f.patch!, ruleId: f.ruleId }] }));
    assert.ok(v.ok, v.ok ? "" : v.message);
    const r = applyPatchesToFile(code, "server/c.js", v.input.patches);
    assert.ok(r.ok);
    assert.equal(r.content.split("\n").length, code.split("\n").length);
    assert.equal(r.content.match(/eval\(/g)?.length, 2);
  });

  it("never uses a line that was shortened for display as patch context", () => {
    const long = "x".repeat(240) + " …";
    assert.equal(knownLines({ snippet: [{ n: 1, text: long, hit: false }, { n: 2, text: "ok", hit: true }] }).size, 1);
  });
});

describe("merge: applying keeps line endings", () => {
  it("inserts after a last line with no newline, and leaves CRLF context alone", () => {
    const one = (o: object) => {
      const v = validateFixPrBody(requestBody({ patches: [makePatch({ file: "f", ...o })] }));
      assert.ok(v.ok);
      return v.input.patches;
    };
    const eof = applyPatchesToFile("x\ny", "f", one({ startLine: 1, endLine: 2, before: "x\ny", after: "x\ny\nz" }));
    assert.ok(eof.ok);
    assert.equal(eof.content, "x\ny\nz");
    const crlf = applyPatchesToFile("a\r\nb\r\nc\r\n", "f", one({ startLine: 1, endLine: 3, before: "a\nb\nc", after: "a\nB1\nB2\nc" }));
    assert.ok(crlf.ok);
    assert.equal(crlf.content, "a\r\nB1\r\nB2\r\nc\r\n");
  });

  it("stays fast on a large region where every line changes", () => {
    const n = 9000;
    const t0 = Date.now();
    const e = lineEdits({ startLine: 1, endLine: n, before: Array(n).fill("a").join("\n"), after: Array(n).fill("b").join("\n") });
    assert.equal(e.length, 1);
    assert.ok(Date.now() - t0 < 1000);
  });
});

/** The browser diff helpers (src/components/fix/diff.ts): rows, word diffs, and patch files that `git apply` accepts. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { describe, it } from "node:test";
import { collapse, combinedPatchText, diffRows, patchText, splitRows, wordDiff, overlaps, gitPath } from "../../src/components/fix/diff";

const file = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);
/** git on Windows rewrites line endings by default; these tests compare exact bytes. */
const EXACT = ["-c", "core.autocrlf=false"];

function region(start: number, end: number) { return file.slice(start - 1, end).join("\n"); }

function applyAndRead(patch: string, files: Record<string, string>): Record<string, string> {
  const dir = mkdtempSync(path.join(tmpdir(), "fixui-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const [f, c] of Object.entries(files)) { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), c); }
  writeFileSync(path.join(dir, "x.patch"), patch);
  execFileSync("git", [...EXACT, "apply", "--check", "x.patch"], { cwd: dir });
  execFileSync("git", [...EXACT, "apply", "x.patch"], { cwd: dir });
  try {
    return Object.fromEntries(Object.keys(files).map((f) => [f, readFileSync(path.join(dir, f), "utf8")]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("diff", () => {
  it("numbers rows from startLine and pairs word highlights", () => {
    const rows = diffRows({ startLine: 10, before: "a\nconst x = eval(req.body.x);\nb", after: "a\nconst x = Number(req.body.x);\nb" });
    assert.deepEqual(rows.map((r) => [r.kind, r.oldNo, r.newNo]), [["ctx", 10, 10], ["del", 11, null], ["add", null, 11], ["ctx", 12, 12]]);
    assert.ok(rows[1].segments!.some((s) => s.changed && s.text === "eval"));
    assert.ok(rows[2].segments!.some((s) => s.changed && s.text === "Number"));
    const split = splitRows(rows);
    assert.equal(split.length, 3);
    assert.equal(split[1].left!.kind, "del");
    assert.equal(split[1].right!.kind, "add");
  });
  it("skips word highlights for unrelated lines", () => {
    assert.equal(wordDiff("return foo(bar);", "if (!ok) throw new Error('nope')"), null);
  });
  it("collapses long unchanged runs", () => {
    const rows = diffRows({ startLine: 1, before: region(1, 30), after: region(1, 30).replace("line 15", "LINE 15") });
    const shown = collapse(rows, (r) => r.kind === "ctx", new Set());
    assert.deepEqual(shown.map((s) => s.type), ["gap", "rows", "gap"]);
    const expanded = collapse(rows, (r) => r.kind === "ctx", new Set(shown.filter((s) => s.type === "gap").map((s) => (s as { id: number }).id)));
    assert.deepEqual(expanded.map((s) => s.type), ["rows"]);
  });
  it("produces a patch git apply accepts", () => {
    const before = region(20, 30);
    const after = before.replace("line 22", "line 22 fixed").replace("line 27\n", "");
    const text = patchText({ file: "src/a.ts", startLine: 20, endLine: 30, before, after });
    const out = applyAndRead(text, { "src/a.ts": file.join("\n") + "\n" });
    assert.equal(out["src/a.ts"], file.join("\n").replace("line 22", "line 22 fixed").replace("line 27\n", "") + "\n");
  });
  it("combines patches with offsets and skips overlaps", () => {
    const p1 = { file: "src/a.ts", startLine: 5, endLine: 9, before: region(5, 9), after: region(5, 9).replace("line 6", "six\nsix b\nsix c") };
    const p2 = { file: "src/a.ts", startLine: 12, endLine: 14, before: region(12, 14), after: region(12, 14).replace("line 13\n", "") };
    const p3 = { file: "src/a.ts", startLine: 6, endLine: 13, before: region(6, 13), after: "x" };
    const p4 = { file: "b c.js", startLine: 1, endLine: 2, before: region(1, 2), after: "one\ntwo" };
    assert.ok(overlaps(p1, p3));
    const known = new Map(file.map((t, i) => [i + 1, t] as [number, string]));
    const { text, included, skipped } = combinedPatchText([p2, p3, p1, p4].map((patch) => ({ patch, known })), ["Drydock patches"]);
    assert.deepEqual(skipped, [p3]);
    assert.equal(included.length, 3);
    const out = applyAndRead(text, { "src/a.ts": file.join("\n") + "\n", "b c.js": file.join("\n") + "\n" });
    assert.ok(out["src/a.ts"].includes("line 5\nsix\nsix b\nsix c\nline 7"));
    assert.ok(out["src/a.ts"].includes("line 12\nline 14"));
    assert.ok(out["b c.js"].startsWith("one\ntwo\nline 3"));
  });
  it("pure insertion and pure deletion regions apply", () => {
    const known = new Map(file.map((t, i) => [i + 1, t] as [number, string]));
    const ins = patchText({ file: "a.js", startLine: 10, endLine: 10, before: "line 10", after: "line 10\nadded" }, known);
    assert.ok(applyAndRead(ins, { "a.js": file.join("\n") + "\n" })["a.js"].includes("line 10\nadded\nline 11"));
    const del = patchText({ file: "a.js", startLine: 10, endLine: 11, before: "line 10\nline 11", after: "" }, known);
    assert.ok(applyAndRead(del, { "a.js": file.join("\n") + "\n" })["a.js"].includes("line 9\nline 12"));
  });
  it("does not use redacted lines as context", () => {
    const known = new Map([[9, 'k = "ab\u2022\u2022\u2022"'], [11, "after"]]);
    const t = patchText({ file: "a.js", startLine: 10, endLine: 10, before: "x", after: "y" }, known);
    assert.ok(!t.includes("\u2022"));
    assert.ok(t.includes(" after"));
  });
  it("quotes unusual paths like git", () => {
    assert.equal(gitPath("a/", 'we"ird.js'), '"a/we\\"ird.js"');
    assert.equal(gitPath("a/", "é.js"), '"a/\\303\\251.js"');
  });
});
describe("alignment", () => {
  it("pairs similar lines and leaves unrelated ones alone", async () => {
    const { alignBlock, diffRows, splitRows } = await import("../../src/components/fix/diff");
    const dels = ["/*jslint evil: true */", "// Insecure use of eval() to parse inputs", "const preTax = eval(req.body.preTax);"];
    const adds = ["// Parse inputs as numbers instead of running them as code", "const preTax = Number.parseInt(req.body.preTax, 10);"];
    const a = alignBlock(dels, adds);
    assert.deepEqual(a[a.length - 1], [2, 1]);
    const rows = diffRows({ startLine: 1, before: dels.join("\n"), after: adds.join("\n") });
    assert.ok(rows.find((r) => r.kind === "del" && r.text.includes("preTax"))!.segments);
    assert.equal(splitRows(rows).length, 3);
  });
});

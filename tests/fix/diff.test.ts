import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { unifiedDiff, unifiedDiffFiles } from "../../src/engine/fix/diff";

/** git diff --no-index output from the `---` line on, with git's function-context labels removed. */
function gitDiff(a: string, b: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "drydock-diff-"));
  try {
    writeFileSync(path.join(dir, "a"), a);
    writeFileSync(path.join(dir, "b"), b);
    let out = "";
    try {
      execFileSync("git", ["diff", "--no-index", "--no-color", "--diff-algorithm=myers", "a", "b"], { cwd: dir, encoding: "utf8", stdio: "pipe" });
    } catch (e) {
      out = String((e as { stdout?: string }).stdout ?? "");
    }
    const lines = out.split("\n");
    const start = lines.findIndex((l) => l.startsWith("--- "));
    return lines
      .slice(start)
      .join("\n")
      .replace("--- a/a", "--- a/f")
      .replace("+++ b/b", "+++ b/f")
      .replace(/^(@@ [^@]+ @@).*$/gm, "$1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const L = (n: number, f = (i: number) => `line ${i}`) => Array.from({ length: n }, (_, i) => f(i + 1)).join("\n") + "\n";

const SAMPLES: [string, string, string][] = [
  ["one line changed", L(10), L(10).replace("line 5\n", "line five\n")],
  ["insert at top", L(6), "new\n" + L(6)],
  ["append at end", L(6), L(6) + "tail\n"],
  ["delete in the middle", L(12), L(12).replace("line 6\nline 7\n", "")],
  ["two hunks far apart", L(40), L(40).replace("line 3\n", "LINE 3\n").replace("line 35\n", "line 35\nextra\n")],
  ["two close changes merge", L(20), L(20).replace("line 5\n", "x\n").replace("line 10\n", "y\n")],
  ["no newline at end of old file", "a\nb\nc", "a\nb\nc\n"],
  ["no newline at end of both", "a\nb\nc", "a\nB\nc"],
  ["from empty", "", "a\nb\n"],
  ["to empty", "a\nb\n", ""],
  ["repeated lines", "x\ny\nx\ny\nx\n", "x\ny\nx\nx\ny\nx\n"],
];

for (const [name, a, b] of SAMPLES) {
  test(`diff matches git diff --no-index: ${name}`, () => {
    assert.equal(unifiedDiffFiles("f", a, b), gitDiff(a, b));
  });
}

test("diff output applies cleanly with git apply on random edits", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const dir = mkdtempSync(path.join(tmpdir(), "drydock-apply-"));
  try {
    for (let t = 0; t < 60; t++) {
      const a = Array.from({ length: 5 + Math.floor(rnd() * 30) }, () => `l${Math.floor(rnd() * 6)}`);
      const b = a.slice();
      for (let e = 0; e < 1 + Math.floor(rnd() * 5); e++) {
        const p = Math.floor(rnd() * b.length);
        const k = rnd();
        if (k < 0.33) b.splice(p, 1);
        else if (k < 0.66) b.splice(p, 0, `n${Math.floor(rnd() * 4)}`);
        else b[p] = `x${Math.floor(rnd() * 4)}`;
      }
      const oa = a.join("\n") + "\n";
      const ob = b.join("\n") + (b.length ? "\n" : "");
      if (oa === ob) continue;
      writeFileSync(path.join(dir, "f"), oa);
      writeFileSync(path.join(dir, "p"), unifiedDiffFiles("f", oa, ob));
      execFileSync("git", ["-c", "core.autocrlf=false", "apply", "p"], { cwd: dir, stdio: "pipe" });
      assert.equal(readFileSync(path.join(dir, "f"), "utf8"), ob);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("region diff uses real file line numbers", () => {
  const before = "  a();\n  b(x);\n  c();";
  const after = "  a();\n  b(y);\n  c();";
  assert.equal(unifiedDiff("src/x.js", before, after, 41), "--- a/src/x.js\n+++ b/src/x.js\n@@ -41,3 +41,3 @@\n   a();\n-  b(x);\n+  b(y);\n   c();\n");
  assert.equal(unifiedDiff("src/x.js", before, before, 41), "");
});

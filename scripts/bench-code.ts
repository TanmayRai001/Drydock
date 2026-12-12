/**
 * Run the code-rule detector over a directory and print its findings.
 *
 *   npx tsx scripts/bench-code.ts <dir> [--json] [--flows]
 *
 * Reads files only; never executes or installs anything from the scanned directory.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { analyzeCode } from "../src/engine/detectors/code";
import type { SourceFile } from "../src/engine/types";
import { isTestPath } from "../src/engine/util";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", ".next", "coverage", "vendor", "bower_components"]);
const CODE = /\.([cm]?[jt]sx?)$/i;

function walk(root: string): SourceFile[] {
  const out: SourceFile[] = [];
  const visit = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name)) continue;
      const abs = join(dir, name);
      // lstat: never follow a symlink out of the scanned folder (same rule as the engine).
      const st = lstatSync(abs, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isDirectory()) visit(abs);
      else if (st.isFile() && CODE.test(name) && !name.endsWith(".d.ts")) {
        const path = relative(root, abs).split("\\").join("/");
        out.push({ path, abs, content: readFileSync(abs, "utf8"), inTestCode: isTestPath(path), kind: "code" });
      }
    }
  };
  visit(root);
  return out;
}

function main(): void {
  const args = process.argv.slice(2);
  const dir = args.find((a) => !a.startsWith("--"));
  if (!dir) {
    console.error("usage: npx tsx scripts/bench-code.ts <dir> [--json] [--flows]");
    process.exit(2);
  }
  const root = resolve(dir);
  const files = walk(root);
  const { findings, stats } = analyzeCode(files);
  if (args.includes("--json")) {
    console.log(JSON.stringify({ root, files: files.length, stats, findings }, null, 2));
    return;
  }
  const sorted = [...findings].sort((a, b) => a.ruleId.localeCompare(b.ruleId) || a.file.localeCompare(b.file) || a.line - b.line);
  for (const f of sorted) {
    const tag = f.inTestCode ? " [test]" : "";
    console.log(`${f.ruleId.padEnd(26)} ${f.severity.padEnd(8)} ${f.confidence.padEnd(6)} ${f.file}:${f.line}${tag}  ${f.title}`);
    if (args.includes("--flows") && f.flow) {
      for (const s of f.flow) console.log(`    ${s.kind.padEnd(6)} L${String(s.line).padEnd(5)} ${s.label}  |  ${s.code}`);
    }
  }
  const byRule = new Map<string, number>();
  for (const f of findings) byRule.set(f.ruleId, (byRule.get(f.ruleId) ?? 0) + 1);
  console.log(`\n${files.length} JS/TS files found, ${stats.filesAnalyzed} analyzed, skipped: ${JSON.stringify(stats.filesSkipped)}, ${stats.durationMs} ms`);
  console.log(`${findings.length} findings: ${[...byRule].map(([r, n]) => `${r}=${n}`).join(", ")}`);
}

main();

/**
 * Shipcheck CLI.
 *
 *   npx tsx scripts/scan.ts <github-url | absolute-or-relative-path> [--json] [--depth N] [--max-files N]
 *
 * Local paths are allowed here without SHIPCHECK_ALLOW_LOCAL, since the CLI
 * runs on the user's own machine.
 */
import { stat } from "node:fs/promises";
import path from "node:path";
import { looksLikeLocalPath } from "../src/engine/fetch";
import { RULES } from "../src/engine/rules/catalog";
import { scanDirectory, scanTarget, ShipcheckError } from "../src/engine/scan";
import type { Finding, ScanResult, Severity } from "../src/engine/types";

interface Args {
  target: string;
  json: boolean;
  depth?: number;
  maxFiles?: number;
}

const USAGE = "Usage: npx tsx scripts/scan.ts <github-url|path> [--json] [--depth N] [--max-files N]";

function parseArgs(argv: string[]): Args {
  let target = "";
  let json = false;
  let depth: number | undefined;
  let maxFiles: number | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") json = true;
    else if (a === "--depth" || a === "--max-files") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) throw new Error(`${a} needs a positive whole number.`);
      if (a === "--depth") depth = n;
      else maxFiles = n;
    } else if (a === "-h" || a === "--help") {
      console.log(USAGE);
      process.exit(0);
    } else if (a.startsWith("--")) throw new Error(`Unknown option ${a}`);
    else if (!target) target = a;
    else throw new Error("Only one target can be scanned at a time.");
  }
  if (!target) throw new Error(USAGE);
  return { target, json, depth, maxFiles };
}

/**
 * Text from a scanned repository (file names, code in evidence, commit subjects) can contain
 * terminal escape sequences that recolour, retitle or even write to the clipboard of the
 * terminal printing them. Replace every control character before printing.
 */
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "\ufffd");

const tty = process.stdout.isTTY;
const paint = (code: string, s: string) => (tty ? `\u001b[${code}m${s}\u001b[0m` : s);
const SEV_COLOR: Record<Severity, string> = { critical: "1;31", high: "31", medium: "33", low: "36" };
const sevTag = (s: Severity) => paint(SEV_COLOR[s], s.toUpperCase().padEnd(8));

function findingLine(f: Finding): string {
  const loc = clean(`${f.file}:${f.line}`);
  const extra = [f.inTestCode ? "test/example, not scored" : "", f.confidence === "medium" ? "medium confidence" : "", f.commit ? clean(`commit ${f.commit.sha} ${f.commit.date.slice(0, 10)}`) : ""]
    .filter(Boolean)
    .join(", ");
  return `${sevTag(f.severity)} ${clean(f.title)}\n           ${paint("2", loc)}${extra ? paint("2", `  (${extra})`) : ""}${f.evidence ? `\n           ${paint("2", clean(f.evidence))}` : ""}`;
}

function printSummary(r: ScanResult): void {
  const c = r.counts;
  console.log("");
  console.log(paint("1", `Shipcheck: ${clean(r.target)}`) + (r.commit ? paint("2", ` @ ${r.commit.slice(0, 7)}`) : ""));
  console.log(`Score ${paint("1", String(r.score))}/100  grade ${paint("1", r.grade)}`);
  console.log(`Findings: ${c.critical} critical, ${c.high} high, ${c.medium} medium, ${c.low} low`);
  console.log(paint("2", `Files scanned ${r.stats.filesScanned}, skipped ${r.stats.filesSkipped}, commits ${r.stats.commitsScanned}, ${(r.stats.durationMs / 1000).toFixed(1)}s`));
  if (r.deductions.length > 0) {
    console.log("\nScore deductions:");
    for (const d of r.deductions) console.log(`  -${String(d.points).padStart(5)}  ${clean(d.title)} (${d.count})`);
  }
  const byId = new Map(r.findings.map((f) => [f.id, f]));
  if (r.topIds.length > 0) {
    console.log(paint("1", "\nFix these first:"));
    r.topIds.forEach((id, i) => {
      const f = byId.get(id);
      if (!f) return;
      console.log(`${i + 1}. ${findingLine(f)}`);
      const rule = RULES[f.ruleId];
      if (rule) console.log(`           ${rule.blastRadius}`);
    });
  }
  if (r.findings.length > 0) {
    console.log(paint("1", `\nAll findings (${r.findings.length}):`));
    for (const f of r.findings) console.log(`   ${findingLine(f)}`);
  } else {
    console.log("\nNo findings.");
  }
  if (r.notes.length > 0) {
    console.log("\nNotes:");
    for (const n of r.notes) console.log(`  - ${clean(n)}`);
  }
  console.log("");
}

async function main(): Promise<void> {
  let args: Args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }
  const ctrl = new AbortController();
  process.once("SIGINT", () => ctrl.abort());
  const onProgress = (stage: string, detail?: string) => {
    if (!args.json || process.stderr.isTTY) process.stderr.write(paint("2", `  … ${stage}${detail ? ` (${detail})` : ""}\n`));
  };
  const common = { historyDepth: args.depth, maxFiles: args.maxFiles, signal: ctrl.signal, onProgress };

  try {
    const local = looksLikeLocalPath(args.target) || (!args.target.includes("://") && (await isDir(args.target)));
    const result = local ? await scanLocal(args.target, common) : await scanTarget(args.target, common);
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else printSummary(result);
  } catch (e) {
    if (e instanceof ShipcheckError) {
      console.error(`Error: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
}

async function isDir(p: string): Promise<boolean> {
  const st = await stat(path.resolve(p)).catch(() => null);
  return !!st && st.isDirectory();
}

async function scanLocal(target: string, common: Parameters<typeof scanDirectory>[1]): Promise<ScanResult> {
  const abs = path.resolve(target);
  if (!(await isDir(abs))) throw new ShipcheckError("invalid-target", `Not a directory: ${abs}`);
  return scanDirectory(abs, { ...common, label: abs });
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});

/**
 * Rebuilds the stored example reports shown at /scan?example=demo and /scan?example=nodegoat.
 *
 *   npx tsx scripts/make-examples.ts [--only demo|nodegoat] [--nodegoat-dir <clone>] [--out <dir>]
 *
 * demo      Generates the demo repository (scripts/make-demo-repo.ts) in a temporary folder,
 *           scans it with scanDirectory and writes src/data/examples/demo.json.
 * nodegoat  Scans OWASP NodeGoat and writes src/data/examples/nodegoat.json. By default it is
 *           cloned with the engine's hardened clone (depth 20, no hooks, no submodules) into the
 *           system temp folder (set TMPDIR to choose it) and deleted afterwards. Pass
 *           --nodegoat-dir to scan a clone you already have instead.
 *
 * Nothing is installed, built or executed from either repository. Before writing, every result
 * is checked: no absolute paths of this machine, no raw secret values from the scanned files or
 * their history, and no unredacted provider-format keys anywhere in the JSON. A failed check
 * stops the script without writing the file.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { findSecrets, secretValuesIn } from "../src/engine/detectors/secrets";
import { acquireTarget, runGit } from "../src/engine/fetch";
import { collectFiles } from "../src/engine/files";
import { attachFixes } from "../src/engine/fix";
import { scanDirectory } from "../src/engine/scan";
import type { ScanResult } from "../src/engine/types";
import { DEMO_LABEL, demoSecrets, makeDemoRepo } from "./make-demo-repo";

export const NODEGOAT_URL = "https://github.com/OWASP/NodeGoat";
const DEFAULT_OUT = path.join(process.cwd(), "src", "data", "examples");

/** Every raw secret in the scanned folder: current files plus anything added in recent history. */
export async function secretValuesOf(dir: string, extra: string[] = []): Promise<string[]> {
  const values = new Set<string>(extra);
  const { files } = await collectFiles(dir);
  for (const f of files) for (const v of secretValuesIn(f.content, f.kind)) values.add(v);
  const log = await runGit(["log", "-p", "-n", "20", "--no-color", "--no-ext-diff", "--no-textconv", "--format=%s"], {
    cwd: dir,
    timeoutMs: 60_000,
    maxBytes: 64 * 1024 * 1024,
  }).catch(() => null);
  if (log && log.code === 0) {
    const added = log.stdout
      .split("\n")
      .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
      .map((l) => l.slice(1))
      .join("\n");
    for (const m of findSecrets(added, { generic: true, bareAssignments: true, maxGeneric: Number.POSITIVE_INFINITY })) {
      values.add(m.value);
      for (const r of m.related) values.add(r);
    }
  }
  return [...values].filter((v) => v.length >= 8);
}

/** Every string in a parsed result, plus each finding's snippet joined into one text. */
function textFields(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) textFields(v, out);
  else if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if (Array.isArray(o.snippet)) out.push(o.snippet.map((l) => String((l as { text?: unknown }).text ?? "")).join("\n"));
    for (const v of Object.values(o)) textFields(v, out);
  }
  return out;
}

/**
 * Problems that must stop an example from being written. `json` is the serialised result,
 * `secrets` raw values that must not appear, `paths` absolute paths that must not appear.
 */
export function exampleProblems(json: string, secrets: string[], paths: string[]): string[] {
  const problems: string[] = [];
  for (const s of secrets) {
    // Redaction keeps the first 4 characters; any 12-character run of the value is a leak.
    const window = Math.min(12, s.length);
    for (let i = 0; i + window <= s.length; i++) {
      if (json.includes(s.slice(i, i + window))) {
        problems.push(`a secret value (starting ${s.slice(0, 4)}…) appears unredacted`);
        break;
      }
    }
  }
  // Pattern check per text field (and per snippet, since a key can span several lines). Running
  // it over the whole JSON would pair a BEGIN marker with an END marker across JSON syntax.
  for (const text of textFields(JSON.parse(json))) {
    for (const m of findSecrets(text)) problems.push(`an unredacted ${m.label} pattern appears in the JSON`);
  }
  for (const p of paths) if (p.length > 1 && json.includes(p)) problems.push(`an absolute path of this machine appears (${p})`);
  if (/(?:^|["'\s(])(?:\/tmp\/|\/home\/[^/"]+\/|\/Users\/[^/"]+\/|\/root\/|[A-Za-z]:\\\\Users\\\\)/.test(json)) {
    problems.push("an absolute home or temp path appears in the JSON");
  }
  return problems;
}

/** Paths that would identify this machine if they showed up in a stored report. */
function machinePaths(...dirs: string[]): string[] {
  return [...new Set([...dirs, tmpdir(), homedir(), process.cwd()].map((d) => path.resolve(d)))];
}

/**
 * Scans `dir`. If the scan pipeline does not attach fixes yet, attaches them here so the stored
 * report shows patches; any patch is then checked by exampleProblems like everything else.
 */
async function scanWithFixes(dir: string, label: string): Promise<ScanResult> {
  const result = await scanDirectory(dir, { label, historyDepth: 20 });
  const hasFixes = result.findings.some((f) => f.patch || f.fixPrompt);
  if (!hasFixes) {
    const { files } = await collectFiles(dir);
    result.findings = attachFixes(files, result.findings);
    if (!result.findings.some((f) => f.patch || f.fixPrompt)) {
      console.warn(`  note: no patches or fix prompts were attached for ${label} (the fix engine returned none).`);
    }
  }
  return result;
}

function summarise(r: ScanResult): string {
  const patches = r.findings.filter((f) => f.patch).length;
  const verified = r.findings.filter((f) => f.patch?.verification.verified).length;
  const prompts = r.findings.filter((f) => f.fixPrompt).length;
  return `score ${r.score} (${r.grade}), ${r.findings.length} findings, ${patches} patches (${verified} verified), ${prompts} fix prompts`;
}

function write(outDir: string, name: string, result: ScanResult, secrets: string[], paths: string[]): void {
  const json = JSON.stringify(result, null, 2) + "\n";
  const problems = exampleProblems(json, secrets, paths);
  if (problems.length > 0) {
    throw new Error(`${name}.json was not written:\n  - ${[...new Set(problems)].join("\n  - ")}`);
  }
  writeFileSync(path.join(outDir, `${name}.json`), json);
  console.log(`  wrote ${path.join(path.relative(process.cwd(), outDir) || ".", `${name}.json`)}: ${summarise(result)}`);
}

export async function buildDemoExample(): Promise<{ result: ScanResult; secrets: string[]; paths: string[] }> {
  const parent = mkdtempSync(path.join(tmpdir(), "shipcheck-demo-"));
  try {
    const repo = makeDemoRepo(path.join(parent, "notes-api"));
    const result = await scanWithFixes(repo.dir, DEMO_LABEL);
    const secrets = await secretValuesOf(repo.dir, demoSecrets());
    return { result, secrets, paths: machinePaths(parent, repo.dir) };
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}

async function buildNodeGoatExample(existing?: string): Promise<{ result: ScanResult; secrets: string[]; paths: string[] }> {
  if (existing) {
    const dir = path.resolve(existing);
    const result = await scanWithFixes(dir, NODEGOAT_URL);
    return { result, secrets: await secretValuesOf(dir), paths: machinePaths(dir) };
  }
  const acquired = await acquireTarget(NODEGOAT_URL, { depth: 20, timeoutMs: 120_000 });
  try {
    const result = await scanWithFixes(acquired.dir, acquired.label);
    return { result, secrets: await secretValuesOf(acquired.dir), paths: machinePaths(acquired.dir) };
  } finally {
    await acquired.cleanup();
  }
}

interface Args {
  only?: "demo" | "nodegoat";
  nodegoatDir?: string;
  out: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { out: DEFAULT_OUT };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--only") {
      const v = argv[++i];
      if (v !== "demo" && v !== "nodegoat") throw new Error("--only takes demo or nodegoat");
      args.only = v;
    } else if (a === "--nodegoat-dir") args.nodegoatDir = argv[++i];
    else if (a === "--out") args.out = path.resolve(argv[++i] ?? "");
    else throw new Error(`Unknown option ${a}. Usage: npx tsx scripts/make-examples.ts [--only demo|nodegoat] [--nodegoat-dir <clone>] [--out <dir>]`);
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.only !== "nodegoat") {
    console.log(`Scanning the demo repo (${DEMO_LABEL})…`);
    const d = await buildDemoExample();
    write(args.out, "demo", d.result, d.secrets, d.paths);
  }
  if (args.only !== "demo") {
    console.log(`Scanning ${NODEGOAT_URL}…`);
    const n = await buildNodeGoatExample(args.nodegoatDir);
    write(args.out, "nodegoat", n.result, n.secrets, n.paths);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}

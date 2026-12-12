import type { Detector, Finding, ScanContext, SourceFile } from "../types";
import { Analyzer } from "./code/analyzer";
import { FileCtx, type ConfigSecret } from "./code/model";
import { collectConfigSecrets } from "./code/config-index";
import { parseSource, skipReason, type SkipReason } from "./code/parse";
import { codeRules } from "./code/rules";

export interface CodeScanStats {
  filesAnalyzed: number;
  filesSkipped: Partial<Record<SkipReason | "time-budget", number>>;
  durationMs: number;
  /** True when the time budget ran out before every code file was analysed. */
  budgetExceeded: boolean;
}

export interface CodeScanOptions {
  /** Stop starting new files after this many milliseconds (default: no limit). */
  budgetMs?: number;
  signal?: AbortSignal;
}

/** Analyze one file. Exposed for tests and for the patch-verification re-scan. */
export function analyzeFile(
  file: SourceFile,
  analyzer = new Analyzer(codeRules),
  configSecrets: Map<string, ConfigSecret> = new Map(),
  parsed?: ReturnType<typeof parseSource>,
): Finding[] | null {
  return runFile(file, analyzer, configSecrets, parsed)?.findings ?? null;
}

function runFile(file: SourceFile, analyzer: Analyzer, configSecrets: Map<string, ConfigSecret>, parsed?: ReturnType<typeof parseSource>): FileCtx | null {
  const ast = parsed === undefined ? parseSource(file.path, file.content) : parsed;
  if (!ast) return null;
  const fc = new FileCtx(file, configSecrets);
  try {
    analyzer.run(ast, fc);
  } catch {
    // Pathological input: keep what was found so far.
  }
  fc.finalize();
  return fc;
}

function codeFiles(files: SourceFile[], stats: CodeScanStats): SourceFile[] {
  const out: SourceFile[] = [];
  for (const file of files) {
    const reason = skipReason(file);
    if (!reason) out.push(file);
    else if (reason !== "not-code") stats.filesSkipped[reason] = (stats.filesSkipped[reason] ?? 0) + 1;
  }
  return out;
}

/** Run every code rule over the code files and report per-file skip reasons. */
export function analyzeCode(files: SourceFile[]): { findings: Finding[]; stats: CodeScanStats } {
  const started = Date.now();
  const analyzer = new Analyzer(codeRules);
  const findings: Finding[] = [];
  const stats: CodeScanStats = { filesAnalyzed: 0, filesSkipped: {}, durationMs: 0, budgetExceeded: false };
  const parsed = codeFiles(files, stats).map((file) => ({ file, ast: parseSource(file.path, file.content) }));
  const configSecrets = collectConfigSecrets(parsed);
  for (const { file, ast } of parsed) {
    const found = analyzeFile(file, analyzer, configSecrets, ast);
    if (!found) {
      stats.filesSkipped["parse-error"] = (stats.filesSkipped["parse-error"] ?? 0) + 1;
      continue;
    }
    stats.filesAnalyzed++;
    findings.push(...found);
  }
  stats.durationMs = Date.now() - started;
  return { findings, stats };
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * The scan pipeline's version of analyzeCode. Parsing and analysis are synchronous, so this
 * yields to the event loop between files (letting timeouts, aborts and other requests run)
 * and stops starting new files once `budgetMs` is spent. Files left over are counted in
 * stats.filesSkipped["time-budget"].
 */
export async function analyzeCodeAsync(
  files: SourceFile[],
  opts: CodeScanOptions = {},
): Promise<{ findings: Finding[]; stats: CodeScanStats; secretLiterals: Map<string, string[]> }> {
  const started = Date.now();
  const deadline = opts.budgetMs === undefined ? Number.POSITIVE_INFINITY : started + opts.budgetMs;
  const analyzer = new Analyzer(codeRules);
  const findings: Finding[] = [];
  const secretLiterals = new Map<string, string[]>();
  const stats: CodeScanStats = { filesAnalyzed: 0, filesSkipped: {}, durationMs: 0, budgetExceeded: false };
  const todo = codeFiles(files, stats);

  const stop = (remaining: number) => {
    stats.budgetExceeded = true;
    stats.filesSkipped["time-budget"] = (stats.filesSkipped["time-budget"] ?? 0) + remaining;
  };

  // Parse everything first: the project-wide index of config secrets needs every AST.
  const parsed: { file: SourceFile; ast: ReturnType<typeof parseSource> }[] = [];
  let i = 0;
  for (; i < todo.length; i++) {
    if (i % 10 === 0) await yieldToEventLoop();
    opts.signal?.throwIfAborted();
    if (Date.now() > deadline) break;
    parsed.push({ file: todo[i], ast: parseSource(todo[i].path, todo[i].content) });
  }
  if (i < todo.length) stop(todo.length - i);

  const configSecrets = collectConfigSecrets(parsed);
  for (let j = 0; j < parsed.length; j++) {
    await yieldToEventLoop();
    opts.signal?.throwIfAborted();
    if (Date.now() > deadline) {
      stop(parsed.length - j);
      break;
    }
    const { file, ast } = parsed[j];
    const fc = runFile(file, analyzer, configSecrets, ast);
    if (!fc) {
      stats.filesSkipped["parse-error"] = (stats.filesSkipped["parse-error"] ?? 0) + 1;
      continue;
    }
    stats.filesAnalyzed++;
    findings.push(...fc.findings);
    if (fc.literals.length) secretLiterals.set(file.path, fc.literals);
  }
  stats.durationMs = Date.now() - started;
  return { findings, stats, secretLiterals };
}

export const detectCode: Detector = (ctx: ScanContext) => analyzeCode(ctx.files).findings;

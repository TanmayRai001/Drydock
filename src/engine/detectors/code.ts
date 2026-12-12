import type { Detector, Finding, ScanContext, SourceFile } from "../types";
import { Analyzer } from "./code/analyzer";
import { FileCtx, type ConfigSecret } from "./code/model";
import { collectConfigSecrets } from "./code/config-index";
import { parseSource, skipReason, type SkipReason } from "./code/parse";
import { codeRules } from "./code/rules";

export interface CodeScanStats {
  filesAnalyzed: number;
  filesSkipped: Partial<Record<SkipReason, number>>;
  durationMs: number;
}

/** Analyze one file. Exposed for tests and for the patch-verification re-scan. */
export function analyzeFile(
  file: SourceFile,
  analyzer = new Analyzer(codeRules),
  configSecrets: Map<string, ConfigSecret> = new Map(),
  parsed?: ReturnType<typeof parseSource>,
): Finding[] | null {
  const ast = parsed === undefined ? parseSource(file.path, file.content) : parsed;
  if (!ast) return null;
  const fc = new FileCtx(file, configSecrets);
  try {
    analyzer.run(ast, fc);
  } catch {
    // Pathological input: keep what was found so far.
  }
  return fc.findings;
}

/** Run every code rule over the code files and report per-file skip reasons. */
export function analyzeCode(files: SourceFile[]): { findings: Finding[]; stats: CodeScanStats } {
  const started = Date.now();
  const analyzer = new Analyzer(codeRules);
  const findings: Finding[] = [];
  const stats: CodeScanStats = { filesAnalyzed: 0, filesSkipped: {}, durationMs: 0 };
  const skip = (r: SkipReason) => (stats.filesSkipped[r] = (stats.filesSkipped[r] ?? 0) + 1);
  const parsed: { file: SourceFile; ast: ReturnType<typeof parseSource> }[] = [];
  for (const file of files) {
    const reason = skipReason(file);
    if (reason) {
      if (reason !== "not-code") skip(reason);
      continue;
    }
    parsed.push({ file, ast: parseSource(file.path, file.content) });
  }
  const configSecrets = collectConfigSecrets(parsed);
  for (const { file, ast } of parsed) {
    const found = analyzeFile(file, analyzer, configSecrets, ast);
    if (!found) {
      skip("parse-error");
      continue;
    }
    stats.filesAnalyzed++;
    findings.push(...found);
  }
  stats.durationMs = Date.now() - started;
  return { findings, stats };
}

export const detectCode: Detector = (ctx: ScanContext) => analyzeCode(ctx.files).findings;

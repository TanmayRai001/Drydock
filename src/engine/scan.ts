/**
 * Scan pipeline: validate -> clone -> files -> secrets -> history -> code -> score.
 *
 * Detector failures never fail the scan: each is caught and recorded as a
 * note. The clone is always removed, whatever happens.
 */
import { lstat } from "node:fs/promises";
import path from "node:path";
import { analyzeCodeAsync, detectCode } from "./detectors/code";
import { scanHistory } from "./detectors/history";
import { detectSecrets, scrubFindings } from "./detectors/secrets";
import { acquireTarget, runGit, DrydockError, type AcquireOptions } from "./fetch";
import { collectFiles, collectMarkup } from "./files";
import { attachFixesAsync } from "./fix";
import { RULES } from "./rules/catalog";
import { pickTop, scoreFindings, sortFindings } from "./score";
import type { Finding, ScanContext, ScanOptions, ScanResult, ScanStage } from "./types";

export { DrydockError } from "./fetch";
export type { DrydockErrorCode } from "./fetch";

const DEFAULT_HISTORY_DEPTH = 20;
/** Time the code checks may take before remaining files are skipped (with a note). */
const DEFAULT_CODE_BUDGET_MS = 60_000;
/** Time patch generation may take before remaining findings get a prompt only (with a note). */
const DEFAULT_FIX_BUDGET_MS = 20_000;
/** Findings listed in one result. The score still counts every finding. */
export const MAX_LISTED_FINDINGS = 500;

export interface DirectoryScanOptions extends ScanOptions {
  /** Label used as ScanResult.target (defaults to the directory path). */
  label?: string;
  /** Notes gathered before the directory scan (e.g. from cloning). */
  notes?: string[];
}

function progress(opts: ScanOptions, stage: ScanStage, detail?: string): void {
  try {
    opts.onProgress?.(stage, detail);
  } catch {
    /* a broken progress callback must not break the scan */
  }
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DrydockError("aborted", "The scan was cancelled.");
}

/** First line of an error message with absolute paths removed: notes are shown to the user. */
function errMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message.split("\n")[0] : String(e);
  return msg.replace(/(?:[A-Za-z]:)?[\\/](?:[^\s'"\\/]+[\\/])+[^\s'"]*/g, "…").slice(0, 200);
}

/** Drops findings whose rule is not in the catalog, so the UI can always explain them. */
function knownRules(findings: Finding[], source: string, notes: string[]): Finding[] {
  const ok = findings.filter((f) => RULES[f.ruleId]);
  if (ok.length < findings.length) notes.push(`${findings.length - ok.length} ${source} finding(s) used an unknown rule id and were dropped.`);
  return ok;
}

/**
 * Runs the code detector over all files (within a time budget); if it throws, re-runs it file
 * by file so one file that crashes the parser only loses that file's findings.
 */
async function runCodeDetector(
  ctx: ScanContext,
  notes: string[],
  secretLiterals: Map<string, string[]>,
  signal?: AbortSignal,
  budgetMs = DEFAULT_CODE_BUDGET_MS,
): Promise<Finding[]> {
  try {
    const { findings, stats, secretLiterals: lits } = await analyzeCodeAsync(ctx.files, { signal, budgetMs });
    for (const [file, l] of lits) secretLiterals.set(file, l);
    const skipped = stats.filesSkipped["time-budget"] ?? 0;
    if (stats.budgetExceeded) notes.push(`The code checks hit their ${Math.round(budgetMs / 1000)} s time limit, so ${skipped} code file(s) were not analysed.`);
    return findings;
  } catch (e) {
    if (signal?.aborted) throw e;
    notes.push(`The code checks hit an error (${errMessage(e)}); retrying file by file.`);
  }
  const out: Finding[] = [];
  const failed: string[] = [];
  for (const file of ctx.files) {
    if (file.kind !== "code") continue;
    checkAborted(signal);
    try {
      out.push(...(await detectCode({ ...ctx, files: [file] })));
    } catch {
      failed.push(file.path);
    }
  }
  if (failed.length > 0) {
    notes.push(`Code checks skipped ${failed.length} file(s) that could not be analysed: ${failed.slice(0, 5).join(", ")}${failed.length > 5 ? ", …" : ""}.`);
  }
  return out;
}

async function headCommit(dir: string): Promise<string | undefined> {
  const r = await runGit(["rev-parse", "--verify", "-q", "HEAD"], { cwd: dir, timeoutMs: 10_000 }).catch(() => null);
  const sha = r?.code === 0 ? r.stdout.trim() : "";
  return /^[0-9a-f]{40}$/.test(sha) ? sha : undefined;
}

/** True when `dir` is the top of a git work tree (has its own .git). */
async function isGitRoot(dir: string): Promise<boolean> {
  const st = await lstat(path.join(dir, ".git")).catch(() => null);
  return !!st && (st.isDirectory() || st.isFile());
}

/** Scans a directory that is already on disk. Used by scanTarget, the CLI and tests. */
export async function scanDirectory(dir: string, opts: DirectoryScanOptions = {}): Promise<ScanResult> {
  const started = Date.now();
  const notes = [...(opts.notes ?? [])];
  const signal = opts.signal;
  const historyDepth = Math.max(1, Math.floor(opts.historyDepth ?? DEFAULT_HISTORY_DEPTH));
  const findings: Finding[] = [];

  progress(opts, "files");
  checkAborted(signal);
  const collected = await collectFiles(dir, { maxFiles: opts.maxFiles, signal }).catch((e: unknown) => {
    if (signal?.aborted) throw new DrydockError("aborted", "The scan was cancelled.");
    throw new DrydockError("invalid-target", `The files could not be read (${errMessage(e)}).`);
  });
  if (collected.truncated) notes.push(`Scan stopped at ${collected.files.length} files to stay within limits; some files were not checked.`);
  progress(opts, "files", `${collected.files.length} files`);

  const hasGit = await isGitRoot(dir);
  const ctx: ScanContext = { root: dir, files: collected.files, hasGit, historyDepth };

  progress(opts, "secrets");
  checkAborted(signal);
  try {
    findings.push(...knownRules(await detectSecrets(ctx), "secret", notes));
  } catch (e) {
    if (signal?.aborted) throw e;
    notes.push(`The secret checks failed (${errMessage(e)}).`);
  }

  progress(opts, "history");
  checkAborted(signal);
  let commitsScanned = 0;
  if (hasGit) {
    try {
      const h = await scanHistory(ctx, { signal });
      commitsScanned = h.commitsScanned;
      notes.push(...h.notes);
      findings.push(...knownRules(h.findings, "history", notes));
    } catch (e) {
      if (signal?.aborted) throw new DrydockError("aborted", "The scan was cancelled.");
      notes.push(`The git history check failed (${errMessage(e)}).`);
    }
  } else {
    notes.push("No git history available, so deleted secrets in old commits were not checked.");
  }

  progress(opts, "code");
  checkAborted(signal);
  /** Hardcoded secret literals the code rules found (JWT/session secrets), per file. */
  const secretLiterals = new Map<string, string[]>();
  try {
    findings.push(...knownRules(await runCodeDetector(ctx, notes, secretLiterals, signal, opts.codeBudgetMs), "code", notes));
  } catch (e) {
    if (signal?.aborted) throw new DrydockError("aborted", "The scan was cancelled.");
    notes.push(`The code checks failed (${errMessage(e)}).`);
  }

  progress(opts, "score");
  // Same id twice (e.g. a detector reporting one issue twice) would confuse the UI.
  const unique = [...new Map(findings.map((f) => [f.id, f])).values()];
  // Redaction is done by each detector; this re-checks every finding whatever produced it.
  scrubFindings(unique, collected.files, secretLiterals);
  const sorted = sortFindings(unique);
  let listed = sorted.slice(0, MAX_LISTED_FINDINGS);
  // Context, fix prompts and verified patches for the listed findings. Failures become notes.
  checkAborted(signal);
  try {
    // Page templates are only read when a redirect fix needs to know which links it would break.
    const markup = listed.some((f) => f.ruleId === "redirect.open" && !f.inTestCode) ? await collectMarkup(dir, signal) : undefined;
    const fixed = await attachFixesAsync(collected.files, listed, {
      markup,
      secretLiterals,
      signal,
      budgetMs: Math.min(DEFAULT_FIX_BUDGET_MS, opts.codeBudgetMs ?? DEFAULT_FIX_BUDGET_MS),
    });
    listed = fixed.findings;
    notes.push(...fixed.notes);
  } catch (e) {
    if (signal?.aborted) throw new DrydockError("aborted", "The scan was cancelled.");
    notes.push(`Fix suggestions could not be prepared (${errMessage(e)}).`);
  }
  const { score, grade, deductions, counts } = scoreFindings(sorted);
  if (sorted.length > listed.length) {
    notes.push(`Only the ${listed.length} most important of ${sorted.length} findings are listed. The score and counts include all of them.`);
  }

  const result: ScanResult = {
    target: opts.label ?? dir,
    commit: hasGit ? await headCommit(dir) : undefined,
    score,
    grade,
    deductions,
    counts,
    topIds: pickTop(listed),
    findings: listed,
    stats: {
      filesScanned: collected.files.length,
      filesSkipped: collected.skipped,
      commitsScanned,
      durationMs: Date.now() - started,
      truncated: collected.truncated,
    },
    notes,
  };
  progress(opts, "done");
  return result;
}

export interface TargetScanOptions extends ScanOptions {
  /** Clone timeout and size cap, and whether local paths are allowed (default: env var). */
  clone?: Pick<AcquireOptions, "timeoutMs" | "maxBytes" | "allowLocal">;
}

/**
 * Scans a public GitHub repo URL or, in local mode (DRYDOCK_ALLOW_LOCAL=1),
 * an absolute directory. Throws DrydockError with a user-facing message for
 * invalid targets, missing/private repos, timeouts, oversize repos and aborts.
 */
export async function scanTarget(target: string, opts: TargetScanOptions = {}): Promise<ScanResult> {
  const started = Date.now();
  const historyDepth = Math.max(1, Math.floor(opts.historyDepth ?? DEFAULT_HISTORY_DEPTH));

  progress(opts, "validate");
  checkAborted(opts.signal);
  progress(opts, "clone");
  const acquired = await acquireTarget(target, { ...opts.clone, depth: historyDepth, signal: opts.signal });
  try {
    progress(opts, "clone", acquired.isLocal ? "local folder" : "downloaded");
    const result = await scanDirectory(acquired.dir, { ...opts, historyDepth, label: acquired.label });
    // Include clone time in the reported duration.
    result.stats.durationMs = Date.now() - started;
    return result;
  } finally {
    await acquired.cleanup().catch(() => undefined);
  }
}

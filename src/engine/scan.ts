/**
 * Scan pipeline: validate -> clone -> files -> secrets -> history -> code -> score.
 *
 * Detector failures never fail the scan: each is caught and recorded as a
 * note. The clone is always removed, whatever happens.
 */
import { lstat } from "node:fs/promises";
import path from "node:path";
import { detectCode } from "./detectors/code";
import { scanHistory } from "./detectors/history";
import { detectSecrets } from "./detectors/secrets";
import { acquireTarget, runGit, ShipcheckError, type AcquireOptions } from "./fetch";
import { collectFiles } from "./files";
import { RULES } from "./rules/catalog";
import { pickTop, scoreFindings, sortFindings } from "./score";
import type { Finding, ScanContext, ScanOptions, ScanResult, ScanStage } from "./types";

export { ShipcheckError } from "./fetch";
export type { ShipcheckErrorCode } from "./fetch";

const DEFAULT_HISTORY_DEPTH = 20;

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
  if (signal?.aborted) throw new ShipcheckError("aborted", "The scan was cancelled.");
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message.split("\n")[0].slice(0, 200) : String(e).slice(0, 200);
}

/** Drops findings whose rule is not in the catalog, so the UI can always explain them. */
function knownRules(findings: Finding[], source: string, notes: string[]): Finding[] {
  const ok = findings.filter((f) => RULES[f.ruleId]);
  if (ok.length < findings.length) notes.push(`${findings.length - ok.length} ${source} finding(s) used an unknown rule id and were dropped.`);
  return ok;
}

/**
 * Runs the code detector over all files; if it throws, re-runs it file by file
 * so one file that crashes the parser only loses that file's findings.
 */
async function runCodeDetector(ctx: ScanContext, notes: string[], signal?: AbortSignal): Promise<Finding[]> {
  try {
    return await detectCode(ctx);
  } catch (e) {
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
    if (signal?.aborted) throw new ShipcheckError("aborted", "The scan was cancelled.");
    throw new ShipcheckError("invalid-target", `The files could not be read (${errMessage(e)}).`);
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
      if (signal?.aborted) throw new ShipcheckError("aborted", "The scan was cancelled.");
      notes.push(`The git history check failed (${errMessage(e)}).`);
    }
  } else {
    notes.push("No git history available, so deleted secrets in old commits were not checked.");
  }

  progress(opts, "code");
  checkAborted(signal);
  try {
    findings.push(...knownRules(await runCodeDetector(ctx, notes, signal), "code", notes));
  } catch (e) {
    if (signal?.aborted) throw new ShipcheckError("aborted", "The scan was cancelled.");
    notes.push(`The code checks failed (${errMessage(e)}).`);
  }

  progress(opts, "score");
  // Same id twice (e.g. a detector reporting one issue twice) would confuse the UI.
  const unique = [...new Map(findings.map((f) => [f.id, f])).values()];
  const sorted = sortFindings(unique);
  const { score, grade, deductions, counts } = scoreFindings(sorted);

  const result: ScanResult = {
    target: opts.label ?? dir,
    commit: hasGit ? await headCommit(dir) : undefined,
    score,
    grade,
    deductions,
    counts,
    topIds: pickTop(sorted),
    findings: sorted,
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
 * Scans a public GitHub repo URL or, in local mode (SHIPCHECK_ALLOW_LOCAL=1),
 * an absolute directory. Throws ShipcheckError with a user-facing message for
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

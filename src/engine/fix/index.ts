// CONTRACT (implemented by the patch-engine work). Signatures of verifyPatch, attachFixes and
// patchFromReplacement are fixed; everything else here is additive.
import type * as t from "@babel/types";
import { analyzeFile } from "../detectors/code";
import { collectConfigSecrets } from "../detectors/code/config-index";
import type { ConfigSecret } from "../detectors/code/model";
import { parseSource, skipReason } from "../detectors/code/parse";
import { findSecrets, redactAll } from "../detectors/secrets";
import type { Finding, Patch, PatchVerification, SourceFile } from "../types";
import { styleOf } from "./ast";
import { captureContext } from "./context";
import { unifiedDiff } from "./diff";
import { regionOf } from "./edit";
import type { TextFile } from "./links";
import { buildFixPrompt } from "./prompt";
import { makeRedactor, type Redactor } from "./redact";
import { TEMPLATES } from "./templates";
import { verifyPatched } from "./verify";

export { unifiedDiff, unifiedDiffFiles } from "./diff";
export { buildFixPrompt } from "./prompt";

/**
 * Re-check a patched version of `file`: parse it, re-run the code rules, and compare with
 * the original findings for that file. Never executes code.
 */
export function verifyPatch(file: SourceFile, patchedContent: string, finding: Finding): PatchVerification {
  try {
    return verifyPatched(file, patchedContent, finding);
  } catch (e) {
    return { parses: false, findingGone: false, newFindings: 0, verified: false, note: `Verification failed to run (${e instanceof Error ? e.name : "error"}).` };
  }
}

export interface FixOptions {
  /** Hardcoded secret literals the code rules found, per file (from the scan); redacted everywhere. */
  secretLiterals?: Map<string, string[]>;
  /** Stop generating patches after this long; remaining findings still get context and a prompt. */
  budgetMs?: number;
  /** A patch whose generation and verification take longer than this is dropped. */
  perFindingMs?: number;
  signal?: AbortSignal;
  /** Page templates (HTML, EJS, ...), so a redirect fix can keep the links that rely on it. */
  markup?: TextFile[];
  /** Benchmarking: also attach patches that failed verification (never use in the product). */
  keepUnverified?: boolean;
}

export interface FixStats {
  /** Findings a template produced a patch for. */
  generated: number;
  verified: number;
  /** Findings that got no patch because the time budget ran out. */
  skippedForTime: number;
  /** Verified patches withheld because the code they touch contains a (redacted) secret. */
  withheldSecret: number;
  errors: number;
}

export interface FixRun {
  findings: Finding[];
  notes: string[];
  stats: FixStats;
}

const DEFAULT_BUDGET_MS = 20_000;
/** Largest `before` or `after` text of a template patch, in UTF-8 bytes. Same as Fix PR's limit. */
export const MAX_PATCH_TEXT_BYTES = 20 * 1024;
const utf8Bytes = (s: string) => Buffer.byteLength(s, "utf8");
const DEFAULT_PER_FINDING_MS = 3_000;

/** Per-run caches: one parse, one redactor per file, and the project config-secret index on demand. */
class FixSession {
  private readonly byPath: Map<string, SourceFile>;
  private readonly asts = new Map<string, t.File | null>();
  private readonly redactors = new Map<string, Redactor>();
  private readonly findingsOf = new Map<string, Finding[] | null>();
  private configIndex: Map<string, ConfigSecret> | null = null;

  constructor(
    readonly files: SourceFile[],
    private readonly literals: Map<string, string[]>,
  ) {
    this.byPath = new Map(files.map((f) => [f.path, f]));
  }

  file(p: string): SourceFile | undefined {
    return this.byPath.get(p);
  }

  ast(file: SourceFile): t.File | null {
    if (!this.asts.has(file.path)) this.asts.set(file.path, skipReason(file) ? null : parseSource(file.path, file.content));
    return this.asts.get(file.path) ?? null;
  }

  /** Code findings of the unpatched file (file-local analysis), computed once per file. */
  originalFindings(file: SourceFile): Finding[] | null {
    if (!this.findingsOf.has(file.path)) {
      const ast = this.ast(file);
      this.findingsOf.set(file.path, ast ? analyzeFile(file, undefined, new Map(), ast) : null);
    }
    return this.findingsOf.get(file.path) ?? null;
  }

  redactor(file: SourceFile): Redactor {
    let r = this.redactors.get(file.path);
    if (!r) {
      r = makeRedactor(file, file.kind === "code" ? this.ast(file) : null, this.literals.get(file.path) ?? []);
      this.redactors.set(file.path, r);
    }
    return r;
  }

  configSecrets(): Map<string, ConfigSecret> {
    if (!this.configIndex) {
      this.configIndex = collectConfigSecrets(this.files.filter((f) => !skipReason(f)).map((f) => ({ file: f, ast: this.ast(f) })));
    }
    return this.configIndex;
  }
}

/** Redaction for text that has no file behind it (e.g. a finding whose file was not collected). */
const selfRedactor: Redactor = Object.assign(
  (s: string) => {
    const own = findSecrets(s, { generic: true, maxGeneric: Number.POSITIVE_INFINITY }).flatMap((m) => [m.value, ...m.related]);
    return own.length ? redactAll(s, own) : s;
  },
  { values: [] as string[], literals: [] as string[], leaks: (s: string) => findSecrets(s).length > 0 },
);

function buildPatch(
  session: FixSession,
  file: SourceFile,
  ast: t.File,
  f: Finding,
  red: Redactor,
  opts: FixOptions,
): { patch: Patch | null; generated: boolean; withheld?: boolean } {
  const template = TEMPLATES[f.ruleId];
  if (!template || f.ruleId.startsWith("secret.")) return { patch: null, generated: false };
  const result = template({ file, content: file.content, ast, finding: f, style: styleOf(file.content, file.path, ast), files: session.files, markup: opts.markup });
  if (!result || result.edits.length === 0) return { patch: null, generated: false };
  let region = regionOf(file.content, result.edits);
  // `before` must be the real file text: if a secret would be masked in it, try without the
  // context lines, and withhold the patch if the changed lines themselves hold the secret.
  if (region && (red(region.before) !== region.before || red(region.after) !== region.after)) region = regionOf(file.content, result.edits, 0);
  if (!region || region.endLine - region.startLine > 200) return { patch: null, generated: false };
  // A few long lines can make a 200-line region megabytes of JSON (before, after and diff each
  // carry it). Fix PR refuses patch text over this size, so a larger patch is no use anyway.
  if (utf8Bytes(region.before) > MAX_PATCH_TEXT_BYTES || utf8Bytes(region.after) > MAX_PATCH_TEXT_BYTES) return { patch: null, generated: false };
  const withheld = red(region.before) !== region.before || red(region.after) !== region.after;
  let verification = verifyPatched(file, region.patched, f, { originalAst: ast, originalFindings: session.originalFindings(file) });
  if (!verification.verified && /did not report this finding again/.test(verification.note ?? "")) {
    // The finding depends on the project-wide index (a secret defined in another file).
    verification = verifyPatched(file, region.patched, f, { originalAst: ast, configSecrets: session.configSecrets() });
  }
  if (!verification.verified && !opts.keepUnverified) return { patch: null, generated: true };
  if (withheld) return { patch: null, generated: true, withheld: verification.verified };
  const before = region.before;
  const after = region.after;
  const patch: Patch = {
    findingId: f.id,
    file: f.file,
    source: "rule",
    startLine: region.startLine,
    endLine: region.endLine,
    before,
    after,
    diff: unifiedDiff(f.file, before, after, region.startLine),
    summary: red(result.summary),
    followUps: result.followUps.map((x) => red(x)),
    verification,
  };
  const texts = [patch.before, patch.after, patch.diff, patch.summary, ...patch.followUps];
  if (texts.some((x) => red.leaks(x))) return { patch: null, generated: true };
  return { patch, generated: true };
}

/** Context, prompt and (maybe) patch for one finding. Never throws. */
function fixOne(session: FixSession, f: Finding, allowPatch: boolean, opts: FixOptions, stats: FixStats): Finding {
  const out: Finding = { ...f };
  const file = session.file(f.file);
  let red: Redactor = selfRedactor;
  let ast: t.File | null = null;
  try {
    if (file) {
      ast = file.kind === "code" ? session.ast(file) : null;
      red = session.redactor(file);
      // History findings point at old commits: the current file is not that code.
      if (f.ruleId !== "secret.history") {
        const ctx = captureContext(file, ast, f, red);
        if (ctx) out.context = ctx;
      }
    }
  } catch {
    /* no context for this finding */
  }
  try {
    let prompt = buildFixPrompt(f, red);
    if (red.leaks(prompt)) prompt = buildFixPrompt({ ...f, title: "Security issue", flow: undefined }, red);
    if (!red.leaks(prompt)) out.fixPrompt = prompt;
  } catch {
    /* no prompt */
  }
  if (!allowPatch || !file || !ast || f.inTestCode || f.commit) return out;
  const started = Date.now();
  try {
    const { patch, generated, withheld } = buildPatch(session, file, ast, f, red, opts);
    if (generated) stats.generated++;
    if (withheld) stats.withheldSecret++;
    const slow = Date.now() - started > (opts.perFindingMs ?? DEFAULT_PER_FINDING_MS);
    if (patch && !slow) {
      out.patch = patch;
      if (patch.verification.verified) stats.verified++;
    }
  } catch {
    stats.errors++;
  }
  return out;
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * The scan pipeline's version of attachFixes: yields between findings, honours the abort
 * signal, and stops generating patches once the time budget is spent (with a note).
 */
export async function attachFixesAsync(files: SourceFile[], findings: Finding[], opts: FixOptions = {}): Promise<FixRun> {
  const session = new FixSession(files, opts.secretLiterals ?? new Map());
  const stats: FixStats = { generated: 0, verified: 0, skippedForTime: 0, withheldSecret: 0, errors: 0 };
  const deadline = Date.now() + (opts.budgetMs ?? DEFAULT_BUDGET_MS);
  const out: Finding[] = [];
  for (let i = 0; i < findings.length; i++) {
    if (i % 5 === 0) await yieldToEventLoop();
    opts.signal?.throwIfAborted();
    const inTime = Date.now() < deadline;
    if (!inTime && TEMPLATES[findings[i].ruleId] && !findings[i].inTestCode) stats.skippedForTime++;
    out.push(fixOne(session, findings[i], inTime, opts, stats));
  }
  const notes: string[] = [];
  if (stats.skippedForTime > 0) notes.push(`Patch generation hit its time limit, so ${stats.skippedForTime} finding(s) got a fix prompt but no patch.`);
  if (stats.withheldSecret > 0) {
    notes.push(`${stats.withheldSecret} patch(es) were not shown because the lines they change contain a secret, which Drydock never prints; use the fix prompt instead.`);
  }
  if (stats.errors > 0) notes.push(`Patch generation failed for ${stats.errors} finding(s); they still have a fix prompt.`);
  return { findings: out, notes, stats };
}

/**
 * For each finding, attach `context`, `fixPrompt` and, where a deterministic template exists
 * and verifies, `patch` (source "rule"). Returns new finding objects; never throws.
 */
export function attachFixes(files: SourceFile[], findings: Finding[], opts: Pick<FixOptions, "markup"> = {}): Finding[] {
  try {
    const session = new FixSession(files, new Map());
    const stats: FixStats = { generated: 0, verified: 0, skippedForTime: 0, withheldSecret: 0, errors: 0 };
    const deadline = Date.now() + DEFAULT_BUDGET_MS;
    return findings.map((f) => {
      try {
        return fixOne(session, f, Date.now() < deadline, opts, stats);
      } catch {
        return f;
      }
    });
  } catch {
    return findings;
  }
}

/** Redaction marks (D7): text holding them is not real code. */
export function hasRedactionMark(text: string): boolean {
  return text.includes("\u2022\u2022");
}

const SCOPE_NOTE = "Verification ran on the function region only: the rest of the file was not available.";
const MAX_REPLACEMENT = 24 * 1024;

/** Build a Patch from an AI-proposed replacement of the finding's context region, then verify it. */
export function patchFromReplacement(finding: Finding, replacementCode: string, source: Patch["source"]): Patch | null {
  try {
    const ctx = finding.context;
    if (!ctx || typeof replacementCode !== "string") return null;
    // A region with a redacted secret is not the real file text, so a patch of it could never
    // apply, and the replacement would write the redaction marks into the code.
    if (hasRedactionMark(ctx.code)) return null;
    let replacement = replacementCode.replace(/\r\n/g, "\n");
    // Tolerate a fenced code block around the replacement.
    const fence = /^\s*```[\w-]*\n([\s\S]*?)\n```\s*$/.exec(replacement);
    if (fence) replacement = fence[1];
    replacement = replacement.replace(/\n+$/, "");
    if (!replacement.trim() || replacement.length > MAX_REPLACEMENT) return null;
    // A virtual file holding only the captured region, at its real line numbers.
    const pad = "\n".repeat(Math.max(0, ctx.startLine - 1));
    const virtual: SourceFile = { path: finding.file, abs: "", content: pad + ctx.code, inTestCode: finding.inTestCode, kind: "code" };
    const verification = (() => {
      try {
        return verifyPatched(virtual, pad + replacement, finding, { scope: SCOPE_NOTE });
      } catch {
        return { parses: false, findingGone: false, newFindings: 0, verified: false, note: `Verification failed to run. ${SCOPE_NOTE}` };
      }
    })();
    const red = makeRedactor(virtual, null);
    const after = red(replacement);
    if (red.leaks(after) || hasRedactionMark(after)) return null;
    return {
      findingId: finding.id,
      file: finding.file,
      source,
      startLine: ctx.startLine,
      endLine: ctx.endLine,
      before: ctx.code,
      after,
      diff: unifiedDiff(finding.file, ctx.code, after, ctx.startLine),
      summary: `${source === "ai" ? "AI-proposed" : "Proposed"} rewrite of lines ${ctx.startLine}–${ctx.endLine}, re-checked by Drydock's rules.`,
      followUps: [],
      verification,
    };
  } catch {
    return null;
  }
}

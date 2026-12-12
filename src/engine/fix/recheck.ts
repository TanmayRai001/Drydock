/**
 * Server-side re-verification of patches against a file's real, current text.
 *
 * A patch's `verification` flags are only a claim when they arrive from a browser: anyone can
 * send `verified: true`. Fix PR therefore re-runs the checks itself on the file as it is on
 * GitHub, before anything is written:
 *
 *   1. the patched file still parses (no more parser errors than the original);
 *   2. the original file really has a finding of the patch's rule inside the lines it replaces;
 *   3. after all the file's patches are applied, no finding of that rule is left in the replaced
 *      lines, every patched rule has at least one finding fewer per patch, and no rule/title
 *      gained a finding anywhere in the file.
 *
 * Only the file itself is analysed (no other files), so a finding that depended on another
 * file (for example a secret defined in a config module) can't be re-checked and is refused.
 * Nothing is executed.
 */
import { analyzeFile } from "../detectors/code";
import { parseSource, skipReason } from "../detectors/code/parse";
import type { Finding, SourceFile } from "../types";
import { isTestPath } from "../util";

export interface RecheckTarget {
  /** Identifies the patch in messages. */
  id: string;
  ruleId: string;
  /** 1-based inclusive range of the replaced lines in the original file. */
  startLine: number;
  endLine: number;
  /** Number of lines that replace them. */
  newLineCount: number;
}

export type RecheckResult = { ok: true } | { ok: false; reason: string; targetId?: string };

function parseErrors(ast: unknown): number {
  const errs = (ast as { errors?: unknown[] } | null)?.errors;
  return Array.isArray(errs) ? errs.length : 0;
}

const key = (f: Finding) => `${f.ruleId}\u0000${f.title}`;

function counts(list: Finding[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const f of list) m.set(key(f), (m.get(key(f)) ?? 0) + 1);
  return m;
}

/**
 * Re-check patches to one file. `original` and `patched` are the full file texts (patched has
 * every target applied). Returns the first problem found, or ok.
 */
export function recheckFile(path: string, original: string, patched: string, targets: RecheckTarget[]): RecheckResult {
  const name = JSON.stringify(path);
  const file: SourceFile = { path, abs: "", content: original, inTestCode: isTestPath(path), kind: "code" };
  const skip = skipReason(file);
  if (skip) {
    const why = skip === "not-code" ? "isn't a JavaScript or TypeScript file" : skip === "too-large" ? "is too large" : skip === "minified" ? "looks minified" : "is in a vendor or build folder";
    return { ok: false, reason: `${name} ${why}, so Shipcheck can't re-check a patch to it.` };
  }
  for (const t of targets) {
    if (t.ruleId.startsWith("secret.")) return { ok: false, targetId: t.id, reason: `A fix for a secret can't be opened as a code change: rotate the key instead.` };
  }

  const origAst = parseSource(path, original);
  const newAst = parseSource(path, patched);
  if (!origAst) return { ok: false, reason: `${name} doesn't parse as it is on GitHub, so Shipcheck can't re-check a patch to it.` };
  if (!newAst || parseErrors(newAst) > parseErrors(origAst)) return { ok: false, reason: `The patched ${name} doesn't parse.` };

  const before = analyzeFile(file, undefined, new Map(), origAst);
  const after = analyzeFile({ ...file, content: patched }, undefined, new Map(), newAst);
  if (!before || !after) return { ok: false, reason: `Shipcheck's checks couldn't run on ${name}.` };

  // Each target needs its own finding inside the lines it replaces.
  const used = new Set<Finding>();
  const removed = new Map<string, number>();
  for (const t of targets) {
    const hit = before.find((f) => !used.has(f) && f.ruleId === t.ruleId && f.line >= t.startLine && f.line <= t.endLine);
    if (!hit) {
      return {
        ok: false,
        targetId: t.id,
        reason: `Shipcheck re-checked ${name} as it is on GitHub and does not find the issue this fix is for (${t.ruleId}) in lines ${t.startLine}-${t.endLine}. It may depend on another file, or the code changed. Scan the repository again.`,
      };
    }
    used.add(hit);
    removed.set(key(hit), (removed.get(key(hit)) ?? 0) + 1);
  }

  // Where each replaced region ends up in the patched file.
  const sorted = [...targets].sort((a, b) => a.startLine - b.startLine);
  let delta = 0;
  for (const t of sorted) {
    const start = t.startLine + delta;
    const end = start + Math.max(0, t.newLineCount - 1);
    if (after.some((f) => f.ruleId === t.ruleId && f.line >= start && f.line <= end)) {
      return { ok: false, targetId: t.id, reason: `Shipcheck re-checked the patched ${name}: the issue (${t.ruleId}) is still reported in the patched lines.` };
    }
    delta += t.newLineCount - (t.endLine - t.startLine + 1);
  }

  const was = counts(before);
  for (const [k, n] of counts(after)) {
    const allowed = (was.get(k) ?? 0) - (removed.get(k) ?? 0);
    if (n > allowed) {
      const rule = k.split("\u0000")[0];
      return {
        ok: false,
        reason:
          (removed.has(k) ? `Shipcheck re-checked the patched ${name}: the issue (${rule}) is still reported.` : `Shipcheck re-checked the patched ${name}: the patches introduce a new finding (${rule}).`),
      };
    }
  }
  return { ok: true };
}

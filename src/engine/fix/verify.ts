/**
 * Patch verification: the patched file must still parse (no new parser errors), the code rules
 * re-run on it must no longer report the finding, and nothing new may be reported. Secret
 * findings are re-checked with the secret detector. Nothing is ever executed.
 */
import type * as t from "@babel/types";
import { analyzeFile } from "../detectors/code";
import type { ConfigSecret } from "../detectors/code/model";
import { parseSource } from "../detectors/code/parse";
import { findSecrets } from "../detectors/secrets";
import type { Finding, PatchVerification, SourceFile } from "../types";
import { findingId } from "../util";

export interface VerifyOptions {
  /** Project-wide index of config secrets, needed for findings that trace a secret to another file. */
  configSecrets?: Map<string, ConfigSecret>;
  /** Extra sentence appended to the verification note (e.g. "ran on the function region only"). */
  scope?: string;
  /** Pre-parsed original, to save a parse. */
  originalAst?: t.File | null;
  /** Findings of the original file (same config index), to save a re-analysis per patch. */
  originalFindings?: Finding[] | null;
}

function parseErrors(ast: t.File | null): number {
  const errs = (ast as unknown as { errors?: unknown[] } | null)?.errors;
  return Array.isArray(errs) ? errs.length : 0;
}

/** Changed line ranges between two texts, from their common leading and trailing lines. */
export function changedLines(a: string, b: string): { pre: number; oldEnd: number; newEnd: number; delta: number } {
  const x = a.split("\n");
  const y = b.split("\n");
  let pre = 0;
  while (pre < x.length && pre < y.length && x[pre] === y[pre]) pre++;
  let suf = 0;
  while (suf < x.length - pre && suf < y.length - pre && x[x.length - 1 - suf] === y[y.length - 1 - suf]) suf++;
  return { pre, oldEnd: x.length - suf, newEnd: y.length - suf, delta: y.length - x.length };
}

/** Where an original line can be in the patched file: [min, max]. */
function mapLine(line: number, c: ReturnType<typeof changedLines>): [number, number] {
  if (line <= c.pre) return [line, line];
  if (line > c.oldEnd) return [line + c.delta, line + c.delta];
  return [c.pre + 1, Math.max(c.pre + 1, c.newEnd)];
}

const within = (n: number, r: [number, number], slack = 0) => n >= r[0] - slack && n <= r[1] + slack;

function sameIssue(a: Finding, b: Finding): boolean {
  return a.ruleId === b.ruleId && a.title === b.title;
}

/** The finding as re-reported on the original content: same id, else same rule, line and title. */
function reproduce(target: Finding, found: Finding[]): Finding | null {
  return found.find((f) => f.id === target.id) ?? found.find((f) => f.ruleId === target.ruleId && f.line === target.line && f.title === target.title) ??
    found.find((f) => f.ruleId === target.ruleId && f.line === target.line) ?? null;
}

interface Compared {
  gone: boolean;
  added: number;
}

/** Matches findings before and after a patch (by rule, title and mapped line). */
function compare(target: Finding, before: Finding[], after: Finding[], c: ReturnType<typeof changedLines>): Compared {
  const left = after.slice();
  const others = before.filter((f) => f !== target);
  // Exact matches first, then same rule anywhere the line can have moved to.
  for (const pass of [0, 1]) {
    for (let i = others.length - 1; i >= 0; i--) {
      const o = others[i];
      const r = mapLine(o.line, c);
      const j = left.findIndex((p) => (pass === 0 ? sameIssue(o, p) && within(p.line, r) : o.ruleId === p.ruleId && within(p.line, r, 1)));
      if (j >= 0) {
        left.splice(j, 1);
        others.splice(i, 1);
      }
    }
  }
  const tr = mapLine(target.line, c);
  const survivor = left.findIndex((p) => p.ruleId === target.ruleId && within(p.line, tr, 1));
  if (survivor >= 0) left.splice(survivor, 1);
  return { gone: survivor < 0, added: left.length };
}

function secretIds(file: SourceFile, content: string): { id: string; value: string; line: number }[] {
  return findSecrets(content, { generic: true, bareAssignments: file.kind !== "code" }).map((s) => ({
    id: findingId("secret.hardcoded", file.path, s.line, `${s.provider}:${s.column}`),
    value: s.value,
    line: s.line,
  }));
}

export function verifyPatched(file: SourceFile, patched: string, finding: Finding, opts: VerifyOptions = {}): PatchVerification {
  const fail = (v: Partial<PatchVerification>, note: string): PatchVerification => ({
    parses: false,
    findingGone: false,
    newFindings: 0,
    ...v,
    verified: false,
    note: opts.scope ? `${note} ${opts.scope}` : note,
  });
  if (patched === file.content) return fail({ parses: true }, "The patch changes nothing.");
  const origAst = opts.originalAst !== undefined ? opts.originalAst : parseSource(file.path, file.content);
  const newAst = parseSource(file.path, patched);
  const parses = !!newAst && (!origAst || parseErrors(newAst) <= parseErrors(origAst));
  if (!parses) return fail({}, "The patched code does not parse.");

  const c = changedLines(file.content, patched);
  const patchedFile: SourceFile = { ...file, content: patched };
  const cs = opts.configSecrets ?? new Map<string, ConfigSecret>();
  const before = opts.originalFindings !== undefined ? opts.originalFindings : origAst ? analyzeFile(file, undefined, cs, origAst) : null;
  const after = analyzeFile(patchedFile, undefined, cs, newAst);
  if (!after) return fail({ parses: true }, "The code checks could not run on the patched file.");

  let gone: boolean;
  let added: number;
  if (finding.ruleId.startsWith("secret.")) {
    const old = secretIds(file, file.content);
    const target = old.find((s) => s.id === finding.id) ?? old.find((s) => s.line === finding.line);
    if (!target) return fail({ parses: true }, "Could not find the secret again in the original code, so the patch was not checked.");
    const now = secretIds(file, patched);
    gone = !now.some((s) => s.value === target.value || s.value.includes(target.value));
    const oldValues = new Set(old.map((s) => s.value));
    added = now.filter((s) => !oldValues.has(s.value)).length;
    // Code findings the patch introduced.
    if (before) added += compare({ ...finding, ruleId: "\u0000none" }, before, after, c).added;
  } else {
    if (!before) return fail({ parses: true }, "The original file could not be analysed, so the patch was not checked.");
    const target = reproduce(finding, before);
    if (!target) {
      return fail({ parses: true }, "The code checks did not report this finding again on this code alone, so the patch could not be checked.");
    }
    ({ gone, added } = compare(target, before, after, c));
  }
  const verified = parses && gone && added === 0;
  const note = verified
    ? "Re-scanned the patched file: it parses, this finding is gone and no new findings appeared."
    : !gone
      ? "Re-scanned the patched file: the finding is still reported."
      : `Re-scanned the patched file: the patch introduced ${added} new finding${added === 1 ? "" : "s"}.`;
  return { parses, findingGone: gone, newFindings: added, verified, note: opts.scope ? `${note} ${opts.scope}` : note };
}

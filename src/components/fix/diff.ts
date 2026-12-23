/**
 * Pure diff helpers for the fix UI: line diff, word-level highlights, split/unified rows and
 * git-apply-able patch text. No React, no DOM, so they can be unit-tested with tsx.
 *
 * Everything is computed from `patch.before` / `patch.after` and the region's `startLine`, so
 * what the viewer shows, what "Copy patch" copies and what ".patch" downloads always agree.
 */
import { mergePatches, regionLines } from "@/engine/fix/merge";
import type { Patch } from "@/engine/types";

export type RowKind = "ctx" | "del" | "add";

/** A piece of a changed line; `changed` pieces get the stronger word highlight. */
export interface Segment {
  text: string;
  changed: boolean;
}

export interface DiffRow {
  kind: RowKind;
  /** Line number in the original file (null for added lines). */
  oldNo: number | null;
  /** Line number in the patched file (null for removed lines). */
  newNo: number | null;
  text: string;
  /** Word-level highlights, present when this line pairs with a similar line on the other side. */
  segments?: Segment[];
}

export interface SplitCell {
  kind: RowKind;
  no: number;
  text: string;
  segments?: Segment[];
}

export interface SplitRow {
  left: SplitCell | null;
  right: SplitCell | null;
}

/** Lines of a region. A trailing newline does not create an extra empty line. */
export function splitLines(text: string): string[] {
  if (!text) return [];
  const t = text.replace(/\r\n?/g, "\n");
  const lines = t.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

type Op = { kind: RowKind; a?: number; b?: number };

/** Above this many DP cells the diff falls back to "remove all, add all" (still correct). */
const MAX_CELLS = 1_500_000;

/**
 * Longest-common-subsequence diff of two sequences. Within each change block removals come
 * before additions, which is what both views and unified diffs expect.
 */
export function lcsDiff<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean = (x, y) => x === y): Op[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && eq(a[pre], b[pre])) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && eq(a[a.length - 1 - suf], b[b.length - 1 - suf])) suf++;

  const ops: Op[] = [];
  for (let i = 0; i < pre; i++) ops.push({ kind: "ctx", a: i, b: i });

  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const n = A.length;
  const m = B.length;
  if (n && m && n * m <= MAX_CELLS) {
    // dp[i][j] = LCS length of A[i..] and B[j..], stored row-major in one typed array.
    const w = m + 1;
    const dp = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = eq(A[i], B[j]) ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    const dels: Op[] = [];
    const adds: Op[] = [];
    const flush = () => {
      ops.push(...dels, ...adds);
      dels.length = 0;
      adds.length = 0;
    };
    while (i < n || j < m) {
      if (i < n && j < m && eq(A[i], B[j])) {
        flush();
        ops.push({ kind: "ctx", a: pre + i, b: pre + j });
        i++;
        j++;
      } else if (j >= m || (i < n && dp[(i + 1) * w + j] >= dp[i * w + j + 1])) {
        dels.push({ kind: "del", a: pre + i });
        i++;
      } else {
        adds.push({ kind: "add", b: pre + j });
        j++;
      }
    }
    flush();
  } else {
    for (let i = 0; i < n; i++) ops.push({ kind: "del", a: pre + i });
    for (let j = 0; j < m; j++) ops.push({ kind: "add", b: pre + j });
  }

  for (let k = 0; k < suf; k++) ops.push({ kind: "ctx", a: a.length - suf + k, b: b.length - suf + k });
  return ops;
}

/* ---------------------------------------------------------------- word-level highlights */

const TOKEN_RE = /\s+|[A-Za-z0-9_$]+|[^\sA-Za-z0-9_$]/g;

export function tokenize(line: string): string[] {
  return line.match(TOKEN_RE) ?? [];
}

function pushSeg(list: Segment[], text: string, changed: boolean) {
  const last = list[list.length - 1];
  if (last && last.changed === changed) last.text += text;
  else list.push({ text, changed });
}

/**
 * Word-level highlights for a removed/added line pair. Returns null when the lines share too
 * little to make highlights useful (then the whole line is simply "changed").
 */
export function wordDiff(oldLine: string, newLine: string): { old: Segment[]; new: Segment[]; score: number } | null {
  const a = tokenize(oldLine);
  const b = tokenize(newLine);
  if (!a.length || !b.length || a.length * b.length > 40_000) return null;
  const ops = lcsDiff(a, b);
  const oldSegs: Segment[] = [];
  const newSegs: Segment[] = [];
  let same = 0;
  for (const op of ops) {
    if (op.kind === "ctx") {
      const t = a[op.a!];
      pushSeg(oldSegs, t, false);
      pushSeg(newSegs, t, false);
      if (t.trim()) same += t.length;
    } else if (op.kind === "del") pushSeg(oldSegs, a[op.a!], true);
    else pushSeg(newSegs, b[op.b!], true);
  }
  const visible = Math.max(oldLine.replace(/\s/g, "").length, newLine.replace(/\s/g, "").length);
  const score = visible ? same / visible : 0;
  if (score < 0.35) return null;
  // A changed run of pure whitespace between unchanged text reads as noise: fold it back in.
  const tidy = (segs: Segment[]) => segs.map((s) => (s.changed && !s.text.trim() ? { ...s, changed: false } : s));
  return { old: mergeSegs(tidy(oldSegs)), new: mergeSegs(tidy(newSegs)), score };
}

function mergeSegs(segs: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const s of segs) pushSeg(out, s.text, s.changed);
  return out;
}

/* ---------------------------------------------------------------- rows */

type Pairing = [number | null, number | null][];

/**
 * Align the removed and added lines of one change block: similar lines pair up (in order, best
 * total similarity), the rest stand alone. Returns pairs of indexes in display order.
 */
export function alignBlock(dels: string[], adds: string[]): Pairing {
  const n = dels.length;
  const m = adds.length;
  if (!n || !m || n * m > 2500) {
    return Array.from({ length: Math.max(n, m) }, (_, k) => [k < n ? k : null, k < m ? k : null]);
  }
  const sim: number[][] = dels.map((d) => adds.map((a) => wordDiff(d, a)?.score ?? 0));
  const w = m + 1;
  const dp = new Float64Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const pair = sim[i][j] > 0 ? dp[(i + 1) * w + j + 1] + sim[i][j] : -1;
      dp[i * w + j] = Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1], pair);
    }
  }
  const out: Pairing = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && sim[i][j] > 0 && dp[i * w + j] === dp[(i + 1) * w + j + 1] + sim[i][j]) out.push([i++, j++]);
    else if (j >= m || (i < n && dp[i * w + j] === dp[(i + 1) * w + j])) out.push([i++, null]);
    else out.push([null, j++]);
  }
  // Unpaired removals and additions that sit next to each other share a row in split view.
  const merged: Pairing = [];
  for (const p of out) {
    const last = merged[merged.length - 1];
    if (last && p[0] === null && last[1] === null && last[0] !== null) {
      last[1] = p[1];
    } else merged.push([...p] as [number | null, number | null]);
  }
  return merged;
}

/** Diff rows for a patch, with real file line numbers starting at `patch.startLine`. */
export function diffRows(patch: Pick<Patch, "before" | "after" | "startLine">): DiffRow[] {
  const a = splitLines(patch.before);
  const b = splitLines(patch.after);
  const start = Math.max(1, patch.startLine || 1);
  const rows: DiffRow[] = lcsDiff(a, b).map((op) =>
    op.kind === "ctx"
      ? { kind: "ctx", oldNo: start + op.a!, newNo: start + op.b!, text: a[op.a!] }
      : op.kind === "del"
        ? { kind: "del", oldNo: start + op.a!, newNo: null, text: a[op.a!] }
        : { kind: "add", oldNo: null, newNo: start + op.b!, text: b[op.b!] },
  );
  // Pair the i-th removed line of a block with its i-th added line for word highlights.
  let i = 0;
  while (i < rows.length) {
    if (rows[i].kind === "ctx") {
      i++;
      continue;
    }
    const dels: DiffRow[] = [];
    const adds: DiffRow[] = [];
    while (i < rows.length && rows[i].kind === "del") dels.push(rows[i++]);
    while (i < rows.length && rows[i].kind === "add") adds.push(rows[i++]);
    for (const [di, ai] of alignBlock(dels.map((r) => r.text), adds.map((r) => r.text))) {
      if (di === null || ai === null) continue;
      const wd = wordDiff(dels[di].text, adds[ai].text);
      if (wd) {
        dels[di].segments = wd.old;
        adds[ai].segments = wd.new;
      }
    }
  }
  return rows;
}

/** Side-by-side rows: context on both sides, removals left, additions right, paired in order. */
export function splitRows(rows: DiffRow[]): SplitRow[] {
  const out: SplitRow[] = [];
  let i = 0;
  while (i < rows.length) {
    const r = rows[i];
    if (r.kind === "ctx") {
      out.push({ left: { kind: "ctx", no: r.oldNo!, text: r.text }, right: { kind: "ctx", no: r.newNo!, text: r.text } });
      i++;
      continue;
    }
    const dels: DiffRow[] = [];
    const adds: DiffRow[] = [];
    while (i < rows.length && rows[i].kind === "del") dels.push(rows[i++]);
    while (i < rows.length && rows[i].kind === "add") adds.push(rows[i++]);
    for (const [di, ai] of alignBlock(dels.map((r) => r.text), adds.map((r) => r.text))) {
      const d = di === null ? undefined : dels[di];
      const a = ai === null ? undefined : adds[ai];
      out.push({
        left: d ? { kind: "del", no: d.oldNo!, text: d.text, segments: d.segments } : null,
        right: a ? { kind: "add", no: a.newNo!, text: a.text, segments: a.segments } : null,
      });
    }
  }
  return out;
}

export type Shown<T> = { type: "rows"; rows: T[]; from: number } | { type: "gap"; count: number; id: number; from: number };

/**
 * Collapse long unchanged runs, keeping `context` lines around every change. Items keep the
 * index (`from`) of their first row so callers can expand a gap by id.
 */
export function collapse<T>(rows: T[], isCtx: (r: T) => boolean, expanded: ReadonlySet<number>, context = 3): Shown<T>[] {
  const out: Shown<T>[] = [];
  let i = 0;
  let current: T[] = [];
  let currentFrom = 0;
  const flushRows = () => {
    if (current.length) out.push({ type: "rows", rows: current, from: currentFrom });
    current = [];
  };
  while (i < rows.length) {
    if (!isCtx(rows[i])) {
      if (!current.length) currentFrom = i;
      current.push(rows[i++]);
      continue;
    }
    let j = i;
    while (j < rows.length && isCtx(rows[j])) j++;
    const atStart = i === 0;
    const atEnd = j === rows.length;
    const keepHead = atStart ? 0 : context;
    const keepTail = atEnd ? 0 : context;
    const hidden = j - i - keepHead - keepTail;
    // Hiding fewer than 3 lines saves nothing; also never hide when the gap was expanded.
    if (hidden >= 3 && !expanded.has(i)) {
      if (!current.length) currentFrom = i;
      current.push(...rows.slice(i, i + keepHead));
      flushRows();
      out.push({ type: "gap", count: hidden, id: i, from: i + keepHead });
      currentFrom = j - keepTail;
      current.push(...rows.slice(j - keepTail, j));
    } else {
      if (!current.length) currentFrom = i;
      current.push(...rows.slice(i, j));
    }
    i = j;
  }
  flushRows();
  return out;
}

export function changeCounts(rows: DiffRow[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const r of rows) {
    if (r.kind === "add") added++;
    else if (r.kind === "del") removed++;
  }
  return { added, removed };
}

/* ---------------------------------------------------------------- patch text */

/** Paths are written the way git writes them: C-style quoted when they hold unusual bytes. */
export function gitPath(prefix: "a/" | "b/", file: string): string {
  const p = prefix + file.replace(/^\/+/, "");
  // Printable ASCII without quotes or backslashes is written as is (git leaves spaces unquoted too).
  if (/^[\x20-\x7e]*$/.test(p) && !/["\\]/.test(p)) return p;
  const bytes = new TextEncoder().encode(p);
  let q = "";
  for (const byte of bytes) {
    if (byte === 0x22) q += '\\"';
    else if (byte === 0x5c) q += "\\\\";
    else if (byte === 0x0a) q += "\\n";
    else if (byte === 0x09) q += "\\t";
    else if (byte < 0x20 || byte >= 0x7f) q += "\\" + byte.toString(8).padStart(3, "0");
    else q += String.fromCharCode(byte);
  }
  return `"${q}"`;
}

interface Hunk {
  oldStart: number;
  oldLen: number;
  newStart: number;
  newLen: number;
  lines: string[];
}

/** Unified-diff hunks with `context` lines, shifted by `offset` lines on the new side. */
function hunksFor(rows: DiffRow[], context: number, offset: number): Hunk[] {
  const changeIdx = rows.map((r, i) => (r.kind === "ctx" ? -1 : i)).filter((i) => i >= 0);
  if (!changeIdx.length) return [];
  const ranges: [number, number][] = [];
  for (const idx of changeIdx) {
    const lo = Math.max(0, idx - context);
    const hi = Math.min(rows.length - 1, idx + context);
    const last = ranges[ranges.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else ranges.push([lo, hi]);
  }
  return ranges.map(([lo, hi]) => {
    const slice = rows.slice(lo, hi + 1);
    const oldLines = slice.filter((r) => r.kind !== "add");
    const newLines = slice.filter((r) => r.kind !== "del");
    // Where the region starts in each file, even when one side is empty (pure insert/delete).
    const firstOld = rows.slice(lo).find((r) => r.oldNo !== null)?.oldNo ?? (rows.findLast((r) => r.oldNo !== null)?.oldNo ?? 0) + 1;
    const firstNew = rows.slice(lo).find((r) => r.newNo !== null)?.newNo ?? (rows.findLast((r) => r.newNo !== null)?.newNo ?? 0) + 1;
    return {
      oldStart: oldLines.length ? oldLines[0].oldNo! : firstOld - 1,
      oldLen: oldLines.length,
      newStart: (newLines.length ? newLines[0].newNo! : firstNew - 1) + offset,
      newLen: newLines.length,
      lines: slice.map((r) => (r.kind === "ctx" ? " " : r.kind === "del" ? "-" : "+") + r.text),
    };
  });
}

function hunkText(h: Hunk): string {
  const range = (start: number, len: number) => (len === 1 ? `${start}` : `${start},${len}`);
  return [`@@ -${range(h.oldStart, h.oldLen)} +${range(h.newStart, h.newLen)} @@`, ...h.lines].join("\n");
}

function fileHeader(file: string): string {
  const a = gitPath("a/", file);
  const b = gitPath("b/", file);
  return [`diff --git ${a} ${b}`, `--- ${a}`, `+++ ${b}`].join("\n");
}

type PatchLike = Pick<Patch, "file" | "before" | "after" | "startLine" | "endLine">;

/** Lines of the original file known from the scan (finding context and snippet), by line number. */
export type KnownLines = ReadonlyMap<number, string>;

/** Redacted secrets (D7) never match the real file, so such lines can't serve as context. */
export function isRedacted(text: string): boolean {
  return text.includes("\u2022\u2022");
}

/**
 * Widen a patch region with up to `context` unchanged lines on each side, taken from lines the
 * scan saw, staying inside [minLine, maxLine]. git apply anchors a hunk with no trailing context
 * to the end of the file, so a region whose last line changes needs real lines after it.
 */
function widen<T extends PatchLike>(p: T, known: KnownLines | undefined, context: number, minLine = 1, maxLine = Infinity): PatchLike {
  if (!known || !known.size) return p;
  const pre: string[] = [];
  for (let n = p.startLine - 1; n >= Math.max(minLine, p.startLine - context); n--) {
    const t = known.get(n);
    if (t === undefined || isRedacted(t)) break;
    pre.unshift(t);
  }
  // The region's real last line comes from its text (a trailing newline adds no line), not endLine.
  const end = p.startLine + Math.max(0, splitLines(p.before).length - 1);
  const post: string[] = [];
  for (let n = end + 1; n <= Math.min(maxLine, end + context); n++) {
    const t = known.get(n);
    if (t === undefined || isRedacted(t)) break;
    post.push(t);
  }
  if (!pre.length && !post.length) return p;
  const join = (mid: string) => [...pre, ...(mid === "" ? [] : splitLines(mid)), ...post].join("\n");
  return { file: p.file, startLine: p.startLine - pre.length, endLine: end + post.length, before: join(p.before), after: join(p.after) };
}

/** A git-apply-able unified diff for one patch (`git apply fix.patch` from the repo root). */
export function patchText(patch: PatchLike, known?: KnownLines, context = 3): string {
  const hunks = hunksFor(diffRows(widen(patch, known, context)), context, 0);
  if (!hunks.length) return "";
  return `${fileHeader(patch.file)}\n${hunks.map(hunkText).join("\n")}\n`;
}

/** True when two patches can't both be applied: they change the same lines, not just nearby ones. */
export function overlaps(a: PatchLike, b: PatchLike): boolean {
  return a.file === b.file && mergePatches([a, b], (p) => p).skipped.length > 0;
}

export interface PatchEntry<T extends PatchLike> {
  patch: T;
  known?: KnownLines;
}

/**
 * One .patch for many patches. All changes to a file become hunks of one file section, and fixes
 * on neighbouring lines share a hunk. A patch that changes the same lines as one already included
 * can't be applied with it, so it is skipped and returned in `skipped`.
 */
export function combinedPatchText<T extends PatchLike>(
  entries: PatchEntry<T>[],
  header: string[] = [],
  context = 3,
): { text: string; included: T[]; skipped: T[] } {
  const byFile = new Map<string, PatchEntry<T>[]>();
  for (const e of entries) byFile.set(e.patch.file, [...(byFile.get(e.patch.file) ?? []), e]);
  const included: T[] = [];
  const skipped: T[] = [];
  const sections: string[] = [];
  for (const file of [...byFile.keys()].sort()) {
    const list = byFile.get(file)!;
    const merged = mergePatches(list, (e) => e.patch);
    skipped.push(...merged.skipped.map((e) => e.patch));
    if (!merged.edits.length) continue;
    included.push(...merged.included.map((e) => e.patch));

    // Every original line we know: from the scan, and (authoritative) from the patches themselves.
    const lines = new Map<number, string>();
    for (const e of list) for (const [n, t] of e.known ?? []) if (!isRedacted(t)) lines.set(n, t);
    for (const e of list) regionLines(e.patch).before.forEach((t, i) => lines.set(e.patch.startLine + i, t));

    // Reports stored by older versions can end a snippet with an empty line that is only the file's
    // final newline. It isn't a line git knows, so don't use the last known line if it is blank.
    // Keep it right after a change, though: a hunk with nothing after the change means "end of file".
    const lastKnown = Math.max(...lines.keys());
    const inPatch = list.some((e) => lastKnown < e.patch.startLine + regionLines(e.patch).before.length);
    if (lines.get(lastKnown) === "" && !inPatch && !merged.edits.some((e) => e.end >= lastKnown)) lines.delete(lastKnown);

    // Group edits whose context touches; `hi` is the first line after the group.
    const groups: { lo: number; hi: number; edits: typeof merged.edits }[] = [];
    for (const e of merged.edits) {
      let lo = e.start;
      let hi = e.end;
      while (e.start - lo < context && lines.has(lo - 1)) lo--;
      while (hi - e.end < context && lines.has(hi)) hi++;
      const last = groups[groups.length - 1];
      if (last && lo <= last.hi) {
        last.hi = Math.max(last.hi, hi);
        last.edits.push(e);
      } else groups.push({ lo, hi, edits: [e] });
    }

    let offset = 0;
    const hunks = groups.map(({ lo, hi, edits }): Hunk => {
      const out: string[] = [];
      let at = lo;
      let delta = 0;
      const keepUntil = (n: number) => {
        for (; at < n; at++) out.push(" " + lines.get(at)!);
      };
      for (const e of edits) {
        keepUntil(e.start);
        for (; at < e.end; at++) out.push("-" + lines.get(at)!);
        out.push(...e.lines.map((t) => "+" + t));
        delta += e.lines.length - (e.end - e.start);
      }
      keepUntil(hi);
      const oldLen = hi - lo;
      const newLen = oldLen + delta;
      const h = { oldStart: oldLen ? lo : lo - 1, oldLen, newStart: (newLen ? lo : lo - 1) + offset, newLen, lines: out };
      offset += delta;
      return h;
    });
    sections.push(`${fileHeader(file)}\n${hunks.map(hunkText).join("\n")}\n`);
  }
  // git apply ignores text before the first "diff --git" line, so a short header is safe there.
  const head = header.length ? header.map((l) => `# ${l.replace(/[\r\n]+/g, " ")}`).join("\n") + "\n\n" : "";
  return { text: sections.length ? head + sections.join("") : "", included, skipped };
}

/** Safe file name for a downloaded patch, e.g. "shipcheck-fix-routes-notes-ts-38.patch". */
export function patchFileName(patch: Pick<Patch, "file" | "startLine">): string {
  const base = patch.file.split("/").slice(-2).join("-").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|-+$/g, "") || "file";
  return `shipcheck-fix-${base}-${patch.startLine}.patch`;
}

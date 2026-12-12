/** Character-level edits on a file and the line region they cover. */

export interface Edit {
  /** Offsets into the original content; start === end inserts. */
  start: number;
  end: number;
  text: string;
}

/** Applies non-overlapping edits. Returns null if any two overlap. */
export function applyEdits(content: string, edits: Edit[]): string | null {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].start < sorted[i - 1].end) return null;
  }
  let out = "";
  let pos = 0;
  for (const e of sorted) {
    if (e.start < pos || e.end < e.start || e.end > content.length) return null;
    out += content.slice(pos, e.start) + e.text;
    pos = e.end;
  }
  return out + content.slice(pos);
}

export interface Region {
  /** 1-based inclusive line range of the original file. */
  startLine: number;
  endLine: number;
  before: string;
  after: string;
  patched: string;
}

function lineAt(content: string, offset: number): number {
  let n = 1;
  for (let i = content.indexOf("\n"); i >= 0 && i < offset; i = content.indexOf("\n", i + 1)) n++;
  return n;
}

/**
 * The whole lines touched by `edits`, widened by `context` unchanged lines on each side, with
 * their text before and after. `before` and `after` exclude the final newline of the region.
 */
export function regionOf(content: string, edits: Edit[], context = 3): Region | null {
  if (edits.length === 0) return null;
  const patched = applyEdits(content, edits);
  if (patched === null) return null;
  const lines = content.split("\n");
  const minOff = Math.min(...edits.map((e) => e.start));
  const maxOff = Math.max(...edits.map((e) => (e.end > e.start ? e.end - 1 : e.end)));
  const startLine = Math.max(1, lineAt(content, minOff) - context);
  // A final newline does not start another line.
  const lastLine = content.endsWith("\n") ? lines.length - 1 : lines.length;
  const endLine = Math.max(startLine, Math.min(lastLine, lineAt(content, maxOff) + context));
  let regionStart = 0;
  for (let i = 1; i < startLine; i++) regionStart += lines[i - 1].length + 1;
  let regionEnd = regionStart;
  for (let i = startLine; i <= endLine; i++) regionEnd += lines[i - 1].length + (i < endLine ? 1 : 0);
  const local = edits.map((e) => ({ start: e.start - regionStart, end: e.end - regionStart, text: e.text }));
  const before = content.slice(regionStart, regionEnd);
  const after = applyEdits(before, local);
  if (after === null) return null;
  return { startLine, endLine, before, after, patched };
}

/** Splices replacement text into `content` in place of lines startLine..endLine (1-based, inclusive). */
export function spliceLines(content: string, startLine: number, endLine: number, replacement: string): string {
  const lines = content.split("\n");
  const head = lines.slice(0, startLine - 1);
  const tail = lines.slice(endLine);
  return [...head, replacement, ...tail].join("\n");
}

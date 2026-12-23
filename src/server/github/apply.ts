import { mergePatches } from "@/engine/fix/merge";
import type { ValidPatch } from "./validate";

/**
 * Apply verified patches to the current text of a file, as it is on GitHub now.
 *
 * Each patch says which lines it replaces (startLine..endLine) and what they contained
 * (`before`). The file may have moved on since the scan, so:
 *   1. if lines startLine..endLine still equal `before` exactly, they are replaced there;
 *   2. otherwise `before` is searched for in the whole file; exactly one match is replaced;
 *   3. no match, or several, is a conflict and nothing is changed.
 * Comparison is line by line on text without line terminators, so CRLF files match LF
 * patches. Untouched lines keep their original bytes, including their line endings; new lines
 * use the file's dominant line ending. Only the lines a patch really changes are written, so
 * fixes on neighbouring lines work together; two that change the same lines are a conflict.
 */

interface Line {
  text: string;
  eol: string;
}

export interface Placement {
  findingId: string;
  /** 1-based inclusive range where `before` was found. */
  startLine: number;
  endLine: number;
  relocated: boolean;
  /** 1-based inclusive ranges this patch changes in the original file (none for pure insertions). */
  oldRanges: [number, number][];
  /** The same changes in the patched file (none for pure deletions). */
  newRanges: [number, number][];
}

export type ApplyResult =
  | { ok: true; content: string; placements: Placement[] }
  | { ok: false; reason: string };

function splitLines(content: string): Line[] {
  return content.split(/(?<=\n)/).map((part) => {
    const m = /\r?\n$/.exec(part);
    return m ? { text: part.slice(0, -m[0].length), eol: m[0] } : { text: part, eol: "" };
  });
}

function matchesAt(lines: Line[], at: number, want: string[]): boolean {
  if (at < 0 || at + want.length > lines.length) return false;
  for (let k = 0; k < want.length; k++) if (lines[at + k].text !== want[k]) return false;
  return true;
}

/** Up to two 0-based positions where `want` occurs, enough to tell unique from ambiguous. */
function findAll(lines: Line[], want: string[]): number[] {
  const found: number[] = [];
  for (let i = 0; i + want.length <= lines.length; i++) {
    if (lines[i].text === want[0] && matchesAt(lines, i, want)) {
      found.push(i);
      if (found.length > 1) break;
    }
  }
  return found;
}

export function applyPatchesToFile(content: string, file: string, patches: ValidPatch[]): ApplyResult {
  const lines = splitLines(content);
  const crlf = lines.filter((l) => l.eol === "\r\n").length;
  const lf = lines.filter((l) => l.eol === "\n").length;
  const dominant = crlf > lf ? "\r\n" : "\n";
  const name = JSON.stringify(file);

  const placed: Array<Placement & { patch: ValidPatch }> = [];
  const ranges = () => ({ oldRanges: [] as [number, number][], newRanges: [] as [number, number][] });
  for (const patch of patches) {
    const want = patch.before.split("\n");
    const at = patch.startLine - 1;
    if (matchesAt(lines, at, want)) {
      placed.push({ patch, findingId: patch.findingId, startLine: patch.startLine, endLine: patch.endLine, relocated: false, ...ranges() });
      continue;
    }
    const found = findAll(lines, want);
    if (found.length === 0) {
      return { ok: false, reason: `The code a fix replaces in ${name} (lines ${patch.startLine}-${patch.endLine} at scan time) is no longer in the file. The repository changed since the scan; scan it again to get fresh fixes.` };
    }
    if (found.length > 1) {
      return { ok: false, reason: `The code a fix replaces in ${name} has moved and now appears more than once, so it is not clear which copy to change. Scan the repository again to get fresh fixes.` };
    }
    placed.push({ patch, findingId: patch.findingId, startLine: found[0] + 1, endLine: found[0] + want.length, relocated: true, ...ranges() });
  }

  placed.sort((a, b) => a.startLine - b.startLine);
  const merged = mergePatches(placed, (p) => ({ startLine: p.startLine, endLine: p.endLine, before: p.patch.before, after: p.patch.after }));
  if (merged.skipped.length) {
    return { ok: false, reason: `Two fixes in ${name} change the same lines, so they can't go into one pull request. If you didn't expect that, the code moved: scan the repository again to get fresh fixes.` };
  }

  // Where each change ends up, while the edits are still in file order.
  let delta = 0;
  for (const e of merged.edits) {
    for (const p of e.owners) {
      if (e.end > e.start) p.oldRanges.push([e.start, e.end - 1]);
      if (e.lines.length) p.newRanges.push([e.start + delta, e.start + delta + e.lines.length - 1]);
    }
    delta += e.lines.length - (e.end - e.start);
  }

  // Bottom-up, so the line numbers of the edits above stay valid.
  for (const e of [...merged.edits].reverse()) {
    // The last new line takes over the ending of the last line it replaces.
    let lastEol = e.end > e.start ? lines[e.end - 2].eol : dominant;
    const prev = lines[e.start - 2];
    if (e.end === e.start && prev && prev.eol === "") {
      // Inserting after a last line that has no newline.
      prev.eol = dominant;
      lastEol = "";
    }
    const replacement: Line[] = e.lines.map((text, j) => ({ text, eol: j === e.lines.length - 1 ? lastEol : dominant }));
    lines.splice(e.start - 1, e.end - e.start, ...replacement);
  }

  return {
    ok: true,
    content: lines.map((l) => l.text + l.eol).join(""),
    placements: placed.map(({ findingId, startLine, endLine, relocated, oldRanges, newRanges }) => ({ findingId, startLine, endLine, relocated, oldRanges, newRanges })),
  };
}

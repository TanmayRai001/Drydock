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
 * use the file's dominant line ending. Patches are applied bottom-up so earlier line numbers
 * stay valid, and patches whose final ranges overlap are a conflict.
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
  for (const patch of patches) {
    const want = patch.before.split("\n");
    const at = patch.startLine - 1;
    if (matchesAt(lines, at, want)) {
      placed.push({ patch, findingId: patch.findingId, startLine: patch.startLine, endLine: patch.endLine, relocated: false });
      continue;
    }
    const found = findAll(lines, want);
    if (found.length === 0) {
      return { ok: false, reason: `The code a fix replaces in ${name} (lines ${patch.startLine}-${patch.endLine} at scan time) is no longer in the file. The repository changed since the scan; scan it again to get fresh fixes.` };
    }
    if (found.length > 1) {
      return { ok: false, reason: `The code a fix replaces in ${name} has moved and now appears more than once, so it is not clear which copy to change. Scan the repository again to get fresh fixes.` };
    }
    placed.push({ patch, findingId: patch.findingId, startLine: found[0] + 1, endLine: found[0] + want.length, relocated: true });
  }

  placed.sort((a, b) => a.startLine - b.startLine);
  for (let k = 1; k < placed.length; k++) {
    if (placed[k].startLine <= placed[k - 1].endLine) {
      return { ok: false, reason: `Two fixes in ${name} now touch the same lines, after the code moved. Scan the repository again to get fresh fixes.` };
    }
  }

  // Bottom-up, so the line numbers of the patches above stay valid.
  for (let k = placed.length - 1; k >= 0; k--) {
    const { patch, startLine, endLine } = placed[k];
    const lastEol = lines[endLine - 1].eol;
    const texts = patch.after === "" ? [] : patch.after.split("\n");
    const replacement: Line[] = texts.map((text, j) => ({ text, eol: j === texts.length - 1 ? lastEol : dominant }));
    lines.splice(startLine - 1, endLine - startLine + 1, ...replacement);
  }

  return {
    ok: true,
    content: lines.map((l) => l.text + l.eol).join(""),
    placements: placed.map(({ findingId, startLine, endLine, relocated }) => ({ findingId, startLine, endLine, relocated })),
  };
}

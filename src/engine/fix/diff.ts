/**
 * Line-based unified diff (Myers' O(ND) algorithm), formatted like `git diff`:
 * `--- a/<file>` / `+++ b/<file>` headers and `@@ -a,b +c,d @@` hunks numbered with
 * real file line numbers.
 */

type Op = { kind: " " | "-" | "+"; text: string; noEol: boolean };

/** Myers' shortest edit script between a and b. Returns null when it needs more than maxD edits. */
function myers(a: string[], b: string[], maxD: number): Op[] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, maxD);
  const offset = max + 1;
  const trace: Int32Array[] = [];
  const v = new Int32Array(2 * max + 3);
  let found = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) x = v[offset + k + 1];
      else x = v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    if (found >= 0) break;
  }
  if (found < 0) return null;
  // Backtrack through the saved V arrays.
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const vd = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && vd[offset + k - 1] < vd[offset + k + 1]) ? k + 1 : k - 1;
    const prevX = vd[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ kind: " ", text: a[x - 1], noEol: false });
      x--;
      y--;
    }
    if (x === prevX) ops.push({ kind: "+", text: b[y - 1], noEol: false });
    else ops.push({ kind: "-", text: a[x - 1], noEol: false });
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    ops.push({ kind: " ", text: a[x - 1], noEol: false });
    x--;
    y--;
  }
  return ops.reverse();
}

/** Edit script between two line arrays; common prefix/suffix are trimmed first. */
export function diffLines(a: string[], b: string[], maxD = 4000): Op[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const midA = a.slice(pre, a.length - suf);
  const midB = b.slice(pre, b.length - suf);
  const mid = myers(midA, midB, maxD) ?? [
    ...midA.map((text) => ({ kind: "-" as const, text, noEol: false })),
    ...midB.map((text) => ({ kind: "+" as const, text, noEol: false })),
  ];
  return compact([
    ...a.slice(0, pre).map((text) => ({ kind: " " as const, text, noEol: false })),
    ...mid,
    ...a.slice(a.length - suf).map((text) => ({ kind: " " as const, text, noEol: false })),
  ]);
}

/**
 * Slides each run of only-deleted or only-added lines down while the line after it equals its
 * first line (the result is the same edit), as git does, so hunks match `git diff` more often.
 */
function compact(ops: Op[]): Op[] {
  for (let pass = 0, moved = true; moved && pass < 100; pass++) {
    moved = false;
    for (let i = 0; i < ops.length; i++) {
      const kind = ops[i].kind;
      if (kind === " ") continue;
      let j = i;
      while (j + 1 < ops.length && ops[j + 1].kind === kind) j++;
      const prevOk = i === 0 || ops[i - 1].kind === " ";
      const next = ops[j + 1];
      if (prevOk && next && next.kind === " " && next.text === ops[i].text) {
        ops[i] = { ...ops[i], kind: " " };
        ops[j + 1] = { ...next, kind };
        moved = true;
      }
      i = j;
    }
  }
  return ops;
}

const NOEOL = "\u0000";

function range(start: number, count: number): string {
  // git prints the line before an empty range, and omits a count of 1.
  const s = count === 0 ? start - 1 : start;
  return count === 1 ? `${s}` : `${s},${count}`;
}

function format(file: string, ops: Op[], firstLine: number, context: number): string {
  const changed = ops.map((o, i) => (o.kind !== " " ? i : -1)).filter((i) => i >= 0);
  if (changed.length === 0) return "";
  // Line numbers of every op.
  const oldNo: number[] = [];
  const newNo: number[] = [];
  let on = firstLine;
  let nn = firstLine;
  for (const o of ops) {
    oldNo.push(on);
    newNo.push(nn);
    if (o.kind !== "+") on++;
    if (o.kind !== "-") nn++;
  }
  const hunks: [number, number][] = [];
  for (const i of changed) {
    const s = Math.max(0, i - context);
    const e = Math.min(ops.length - 1, i + context);
    const last = hunks[hunks.length - 1];
    if (last && s <= last[1] + 1) last[1] = Math.max(last[1], e);
    else hunks.push([s, e]);
  }
  let out = `--- a/${file}\n+++ b/${file}\n`;
  for (const [s, e] of hunks) {
    const slice = ops.slice(s, e + 1);
    const oc = slice.filter((o) => o.kind !== "+").length;
    const nc = slice.filter((o) => o.kind !== "-").length;
    out += `@@ -${range(oldNo[s], oc)} +${range(newNo[s], nc)} @@\n`;
    for (const o of slice) {
      out += `${o.kind}${o.text}\n`;
      if (o.noEol) out += "\\ No newline at end of file\n";
    }
  }
  return out;
}

function toOps(a: string[], b: string[]): Op[] {
  return diffLines(a, b).map((o) => {
    if (!o.text.endsWith(NOEOL)) return o;
    return { ...o, text: o.text.slice(0, -1), noEol: true };
  });
}

/** Splits file content into lines, marking a last line that has no trailing newline. */
function fileLines(content: string): string[] {
  if (content === "") return [];
  const lines = content.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  else lines[lines.length - 1] += NOEOL;
  return lines;
}

/** Unified diff of two whole files, as `git diff --no-index` would print it after its header lines. */
export function unifiedDiffFiles(file: string, oldContent: string, newContent: string, context = 3): string {
  return format(file, toOps(fileLines(oldContent), fileLines(newContent)), 1, context);
}

/**
 * Unified diff of a region: `before` and `after` are whole lines (without a final newline) that
 * start at `startLine` of the real file, so hunk headers carry real line numbers.
 */
export function unifiedDiff(file: string, before: string, after: string, startLine = 1, context = 3): string {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  return format(file, diffLines(a, b), startLine, context);
}

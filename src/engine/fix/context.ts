/**
 * Captures the code around a finding at scan time (the clone is deleted afterwards), so a fix
 * can be drafted later: the enclosing function, or a window of lines when there is none.
 * Always redacted.
 */
import type * as t from "@babel/types";
import { isFunction } from "../detectors/code/ast";
import type { CodeContext, Finding, SourceFile } from "../types";
import { walk, type Node } from "./ast";
import type { Redactor } from "./redact";

export const MAX_CONTEXT_BYTES = 6 * 1024;
const WINDOW = 15;
const SECRET_WINDOW = 3;

function hitRange(f: Finding): [number, number] {
  const hits = f.snippet.filter((l) => l.hit).map((l) => l.n);
  const end = hits.length ? Math.max(f.line, ...hits) : f.line;
  return [f.line, Math.min(end, f.line + 40)];
}

/** Innermost function containing lines [from, to], widened to its whole statement when that stays small. */
function functionRange(ast: t.File, from: number, to: number): [number, number] | null {
  let best: { s: number; e: number; parents: Node[]; node: Node } | null = null;
  walk(ast, (n, parents) => {
    const s = n.loc?.start.line ?? 0;
    const e = n.loc?.end.line ?? 0;
    if (s > from || e < to) return false;
    if (isFunction(n)) best = { s, e, parents: parents.slice(), node: n };
  });
  if (!best) return null;
  const b = best as { s: number; e: number; parents: Node[]; node: Node };
  let s = b.s;
  let e = b.e;
  // `app.get("/x", (req, res) => { ... })` or `const h = async () => {}`: include the statement.
  for (let i = b.parents.length - 1; i >= 0; i--) {
    const p = b.parents[i];
    if (isFunction(p) || p.type === "BlockStatement" || p.type === "Program" || p.type === "ClassBody") break;
    if (/Statement$|Declaration$/.test(p.type)) {
      const ps = p.loc?.start.line ?? s;
      const pe = p.loc?.end.line ?? e;
      if (pe - ps <= e - s + 6) {
        s = ps;
        e = pe;
      }
      break;
    }
  }
  return [s, e];
}

function window(lines: string[], from: number, to: number, w: number): [number, number] {
  return [Math.max(1, from - w), Math.min(lines.length, to + w)];
}

function take(lines: string[], s: number, e: number): string {
  return lines.slice(s - 1, e).join("\n");
}

/**
 * Context for one finding. `ast` is the parsed file (null for non-code or unparsable files).
 * Returns undefined for findings that point at no file content (e.g. a file that is gone).
 */
export function captureContext(file: SourceFile | undefined, ast: t.File | null, f: Finding, redact: Redactor): CodeContext | undefined {
  if (!file) return undefined;
  const lines = file.content.split("\n");
  if (f.line < 1 || f.line > lines.length) return undefined;
  const [from, to] = hitRange(f);
  let range: [number, number];
  if (f.ruleId.startsWith("secret.")) range = window(lines, from, Math.min(to, from + 3), SECRET_WINDOW);
  else range = (ast && functionRange(ast, from, to)) || window(lines, from, to, WINDOW);

  let code = redact(take(lines, range[0], range[1]));
  if (code.length > MAX_CONTEXT_BYTES) {
    range = window(lines, from, to, WINDOW);
    code = redact(take(lines, range[0], range[1]));
  }
  // Still too big (very long lines): shrink the window, then clip what is left.
  for (let w = WINDOW - 5; code.length > MAX_CONTEXT_BYTES && w >= 0; w -= 5) {
    range = window(lines, from, from, w);
    code = redact(take(lines, range[0], range[1]));
  }
  if (code.length > MAX_CONTEXT_BYTES) {
    code = code
      .split("\n")
      .map((l) => (l.length > 400 ? l.slice(0, 400) + " …" : l))
      .join("\n")
      .slice(0, MAX_CONTEXT_BYTES);
  }
  if (redact.leaks(code)) return undefined;
  code = code.replace(/\r$/gm, "");
  return { startLine: range[0], endLine: range[0] + code.split("\n").length - 1, code };
}

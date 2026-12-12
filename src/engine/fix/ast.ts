/**
 * Small AST helpers for the fix engine: a parent-aware walk, sink lookup by line and
 * a few source-text utilities. Built on the same parser the code rules use.
 */
import type * as t from "@babel/types";
import { VISITOR_KEYS } from "@babel/types";
import { isFunction, type Node } from "../detectors/code/ast";

export type { Node };

const SKIP = new Set(["typeAnnotation", "returnType", "typeParameters", "typeArguments", "superTypeArguments", "decorators"]);

/** Depth-first walk. `visit` returns false to skip a node's children. Parents are outermost first. */
export function walk(root: Node, visit: (n: Node, parents: Node[]) => boolean | void, maxDepth = 400): void {
  const parents: Node[] = [];
  const rec = (n: Node): void => {
    if (parents.length > maxDepth) return;
    if (visit(n, parents) === false) return;
    parents.push(n);
    for (const key of VISITOR_KEYS[n.type] ?? []) {
      if (SKIP.has(key)) continue;
      const c = (n as unknown as Record<string, unknown>)[key];
      if (Array.isArray(c)) {
        for (const x of c) if (x && typeof x === "object" && "type" in x) rec(x as Node);
      } else if (c && typeof c === "object" && "type" in c) rec(c as Node);
    }
    parents.pop();
  };
  rec(root);
}

export interface Located<T extends Node = Node> {
  node: T;
  /** Ancestors, outermost first (File/Program at index 0). */
  parents: Node[];
}

/** Every node starting on `line` that satisfies `pred`, with its ancestors. */
export function nodesAtLine(ast: t.File, line: number, pred: (n: Node, parents: Node[]) => boolean): Located[] {
  const out: Located[] = [];
  walk(ast, (n, parents) => {
    const s = n.loc?.start.line ?? 0;
    const e = n.loc?.end.line ?? 0;
    // Prune subtrees that cannot contain the line.
    if (e < line || s > line) return false;
    if (s === line && pred(n, parents)) out.push({ node: n, parents: parents.slice() });
  });
  return out;
}

export function src(content: string, n: Node): string {
  return content.slice(n.start ?? 0, n.end ?? 0);
}

/** Whitespace-collapsed source, for comparing a node with a finding's evidence. */
export function flat(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Picks the candidate whose text matches the finding's evidence (evidence is the collapsed, clipped,
 * redacted text of the reported node). Returns null when the choice is ambiguous.
 */
export function pickByEvidence<T extends Located>(cands: T[], content: string, evidence: string | undefined): T | null {
  if (cands.length === 0) return null;
  if (cands.length === 1) return cands[0];
  if (!evidence) return null;
  // Compare the part before any redaction mark or clipping ellipsis.
  const ev = evidence.split(/[•…]/)[0].trim();
  if (ev.length < 6) return null;
  const hits = cands.filter((c) => flat(src(content, c.node)).startsWith(ev));
  if (hits.length === 1) return hits[0];
  // Nested calls of one chain all start alike: the reported node is the one whose text is the evidence.
  const exact = hits.filter((c) => flat(src(content, c.node)) === evidence.trim());
  return exact.length === 1 ? exact[0] : null;
}

export function enclosingFunction(parents: Node[]): t.Function | null {
  for (let i = parents.length - 1; i >= 0; i--) if (isFunction(parents[i])) return parents[i] as t.Function;
  return null;
}

const STATEMENT_PARENTS = new Set(["BlockStatement", "Program", "SwitchCase", "StaticBlock"]);

/** The nearest ancestor (or node) that is a statement sitting directly in a block or the program body. */
export function enclosingStatement(node: Node, parents: Node[]): { stmt: Node; container: Node } | null {
  const chain = [...parents, node];
  for (let i = chain.length - 1; i > 0; i--) {
    const p = chain[i - 1];
    if (STATEMENT_PARENTS.has(p.type)) {
      const s = chain[i];
      if (/Statement$|Declaration$/.test(s.type)) return { stmt: s, container: p };
      return null;
    }
  }
  return null;
}

/** The statement directly inside Program that contains the node. */
export function topLevelStatement(node: Node, parents: Node[]): Node | null {
  const chain = [...parents, node];
  for (let i = 0; i < chain.length - 1; i++) if (chain[i].type === "Program") return chain[i + 1];
  return null;
}

/** Leading whitespace of a 1-based line. */
export function indentOf(content: string, line: number): string {
  const start = lineStart(content, line);
  const m = /^[ \t]*/.exec(content.slice(start, start + 200));
  return m ? m[0] : "";
}

/** Offset of the first character of a 1-based line. */
export function lineStart(content: string, line: number): number {
  let off = 0;
  for (let i = 1; i < line; i++) {
    const nl = content.indexOf("\n", off);
    if (nl < 0) return content.length;
    off = nl + 1;
  }
  return off;
}

/** Indent unit used by the file (tab, 2 or 4 spaces). */
export function indentUnit(content: string): string {
  const lines = content.split("\n").slice(0, 400);
  let tabs = 0;
  let two = 0;
  let four = 0;
  for (const l of lines) {
    if (l.startsWith("\t")) tabs++;
    else {
      const m = /^( +)\S/.exec(l);
      if (m) {
        if (m[1].length % 4 === 0) four++;
        else if (m[1].length % 2 === 0) two++;
      }
    }
  }
  if (tabs > two + four) return "\t";
  return two > 0 || four === 0 ? "  " : "    ";
}

export interface Style {
  semi: boolean;
  quote: "'" | '"';
  indent: string;
  ts: boolean;
  esm: boolean;
  eol: "\n" | "\r\n";
}

/** Code style of a file, so inserted lines look like the code around them. */
export function styleOf(content: string, path: string, ast: t.File): Style {
  const lines = content.split("\n").slice(0, 600);
  let semi = 0;
  let bare = 0;
  for (const raw of lines) {
    const l = raw.replace(/\/\/.*$/, "").trimEnd();
    if (!l || /[{}(,[]$|^\s*(\/\*|\*)|=>$/.test(l)) continue;
    if (l.endsWith(";")) semi++;
    else if (/[\w)\]'"`]$/.test(l)) bare++;
  }
  const single = (content.match(/'[^'\n]{0,80}'/g) ?? []).length;
  const double = (content.match(/"[^"\n]{0,80}"/g) ?? []).length;
  const esm = ast.program.body.some((s) => s.type === "ImportDeclaration" || s.type.startsWith("Export"));
  return {
    semi: semi >= bare,
    quote: single > double ? "'" : '"',
    indent: indentUnit(content),
    ts: /\.[cm]?tsx?$/i.test(path),
    esm,
    eol: content.includes("\r\n") ? "\r\n" : "\n",
  };
}

/** A JS string literal in the file's quote style. */
export function quote(s: string, style: Pick<Style, "quote">): string {
  const q = style.quote;
  const body = s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\r/g, "\\r").split(q).join("\\" + q);
  return q + body + q;
}

/** Escapes text for use inside a template literal. */
export function templateText(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
}

/** True when an identifier name occurs as a whole word in the text. */
export function mentions(text: string, name: string): boolean {
  return new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`).test(text);
}

/** A name not yet used anywhere in `text`. */
export function freshName(text: string, base: string): string {
  if (!mentions(text, base)) return base;
  for (let i = 2; i < 50; i++) if (!mentions(text, `${base}${i}`)) return `${base}${i}`;
  return `${base}_${Date.now() % 1000}`;
}

/** Param names of a function, for spotting the request/response objects. */
export function paramNames(fn: t.Function | null): string[] {
  if (!fn) return [];
  return fn.params.map((p) => (p.type === "Identifier" ? p.name : p.type === "AssignmentPattern" && p.left.type === "Identifier" ? p.left.name : ""));
}

/** Name of the HTTP response object in the nearest handler that has one (res/response/reply). */
export function responseName(parents: Node[]): string | null {
  for (let i = parents.length - 1; i >= 0; i--) {
    const p = parents[i];
    if (!isFunction(p)) continue;
    const names = paramNames(p as t.Function);
    const hit = names.find((n) => n === "res" || n === "response");
    if (hit) return hit;
    if (names.length >= 2 && /^(req|request)$/.test(names[0]) && names[1]) return names[1];
  }
  return null;
}

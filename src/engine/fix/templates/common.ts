import type * as t from "@babel/types";
import { isCall, isMember, memberPath, propName, unwrap } from "../../detectors/code/ast";
import { enclosingFunction, enclosingStatement, indentOf, lineStart, nodesAtLine, pickByEvidence, src, topLevelStatement, walk, type Located, type Node, type Style } from "../ast";
import type { Edit } from "../edit";
import type { TemplateCtx } from "./types";

/** The node the finding points at: on the finding's line, matching `pred`, disambiguated by evidence. */
export function locate(ctx: TemplateCtx, pred: (n: Node, parents: Node[]) => boolean): Located | null {
  const cands = nodesAtLine(ctx.ast, ctx.finding.line, pred);
  return pickByEvidence(cands, ctx.content, ctx.finding.evidence);
}

export function isCallTo(n: Node, names: Set<string> | string[]): n is t.CallExpression {
  if (!isCall(n)) return false;
  const c = unwrap(n.callee as Node);
  const set = names instanceof Set ? names : new Set(names);
  if (c && c.type === "Identifier") return set.has(c.name);
  if (c && isMember(c)) return set.has(propName(c) ?? "");
  return false;
}

export function semi(style: Style): string {
  return style.semi ? ";" : "";
}

/**
 * Inserts lines before the statement that contains `node` (same indentation). Returns null when
 * that statement does not start its own line.
 */
export function insertBeforeStatement(ctx: TemplateCtx, loc: Located, lines: string[]): Edit | null {
  const es = enclosingStatement(loc.node, loc.parents);
  if (!es) return null;
  return insertBeforeNode(ctx, es.stmt, lines);
}

export function insertBeforeNode(ctx: TemplateCtx, stmt: Node, lines: string[]): Edit | null {
  const line = stmt.loc?.start.line ?? 0;
  const ls = lineStart(ctx.content, line);
  const indent = indentOf(ctx.content, line);
  if (ls + indent.length !== stmt.start) return null;
  return { start: ls, end: ls, text: lines.map((l) => indent + l + ctx.style.eol).join("") };
}

/** Inserts lines after the statement (it must end its line). */
export function insertAfterNode(ctx: TemplateCtx, stmt: Node, lines: string[]): Edit | null {
  const end = stmt.end ?? 0;
  const nl = ctx.content.indexOf("\n", end);
  const rest = ctx.content.slice(end, nl < 0 ? ctx.content.length : nl);
  if (rest.trim() !== "" && !/^\s*(\/\/.*)?\r?$/.test(rest)) return null;
  const indent = indentOf(ctx.content, stmt.loc?.start.line ?? 1);
  const at = nl < 0 ? ctx.content.length : nl + 1;
  const text = lines.map((l) => indent + l + ctx.style.eol).join("");
  return { start: at, end: at, text: nl < 0 ? ctx.style.eol + text : text };
}

/** Inserts lines just before the top-level statement containing the node (module scope). */
export function insertAtModuleScope(ctx: TemplateCtx, loc: Located, lines: string[]): Edit | null {
  const top = topLevelStatement(loc.node, loc.parents);
  if (!top) return null;
  return insertBeforeNode(ctx, top, [...lines, ""]);
}

/** `cookieSecret` -> `COOKIE_SECRET`. */
export function envName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
}

/** A text check that makes the app refuse to start without the variable. */
export function startupCheck(ctx: TemplateCtx, expr: string, name: string): string {
  const q = ctx.style.quote;
  return `if (!${expr}) throw new Error(${q}${name} is not set${q})${semi(ctx.style)}`;
}

/** `process.env.X`, typed as a string in TypeScript files. */
export function envExpr(ctx: TemplateCtx, name: string): string {
  return ctx.style.ts ? `process.env.${name} ?? ${ctx.style.quote}${ctx.style.quote}` : `process.env.${name}`;
}

/** The only declarator of `name` in the function (or program), when the name is never reassigned. */
export function soleDeclaration(ctx: TemplateCtx, scopeNode: Node, name: string): t.VariableDeclarator | null {
  let decl: t.VariableDeclarator | null = null;
  let count = 0;
  let assigned = false;
  walk(scopeNode, (n) => {
    if (n.type === "VariableDeclarator" && n.id.type === "Identifier" && n.id.name === name) {
      decl = n;
      count++;
    }
    if (n.type === "AssignmentExpression" && n.left.type === "Identifier" && n.left.name === name) assigned = true;
    if (n.type === "UpdateExpression" && n.argument.type === "Identifier" && n.argument.name === name) assigned = true;
  });
  return count === 1 && !assigned ? decl : null;
}

/** Number of times an identifier is read (not declared, not a property key) inside a node. */
export function referenceCount(scopeNode: Node, name: string): number {
  let n = 0;
  walk(scopeNode, (x, parents) => {
    if (x.type !== "Identifier" || x.name !== name) return;
    const p = parents[parents.length - 1];
    if (p && p.type === "VariableDeclarator" && p.id === x) return;
    if (p && (p.type === "MemberExpression" || p.type === "OptionalMemberExpression") && p.property === x && !p.computed) return;
    if (p && p.type === "ObjectProperty" && p.key === x && !p.computed && !p.shorthand) return;
    n++;
  });
  return n;
}

export function scopeOf(loc: Located): Node {
  return (enclosingFunction(loc.parents) as Node | null) ?? loc.parents[0];
}

/** Dotted path of a member chain as text, or null. */
export function pathText(n: Node | null | undefined): string | null {
  const p = memberPath(n);
  return p ? p.join(".") : null;
}

/** Package names listed in the package.json files that were scanned. */
export function dependencies(files: TemplateCtx["files"], forPath: string): Set<string> {
  const out = new Set<string>();
  // Nearest package.json walking up from the file, plus the root one.
  const dirs: string[] = [];
  const parts = forPath.split("/");
  for (let i = parts.length - 1; i >= 0; i--) dirs.push(parts.slice(0, i).join("/"));
  for (const d of dirs) {
    const pj = files.find((f) => f.path === (d ? `${d}/package.json` : "package.json"));
    if (!pj) continue;
    try {
      const j = JSON.parse(pj.content) as Record<string, Record<string, string> | undefined>;
      for (const k of ["dependencies", "devDependencies", "peerDependencies"]) for (const name of Object.keys(j[k] ?? {})) out.add(name);
    } catch {
      /* not JSON */
    }
  }
  return out;
}

export { src };

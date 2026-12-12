/**
 * inject.sql: a query built by concatenation or a template string becomes a parameterised
 * query with the placeholder style of the driver. No driver identified, no patch.
 */
import type * as t from "@babel/types";
import { isMember, memberPath, propName, stringValue, unwrap } from "../../detectors/code/ast";
import { quote, src, templateText, walk, type Node } from "../ast";
import type { Edit } from "../edit";
import { isCallTo, locate, referenceCount, scopeOf, soleDeclaration } from "./common";
import type { Template, TemplateCtx } from "./types";

type Driver = "pg" | "mysql" | "sqlite" | "knex" | "sequelize" | "prisma";
type Part = { text: string } | { expr: Node };

const SQL_METHODS = new Set(["query", "execute", "raw", "$queryRawUnsafe", "$executeRawUnsafe", "whereRaw", "orWhereRaw", "havingRaw", "orderByRaw", "joinRaw", "all", "get", "run", "each"]);
const KNEX_RAW = new Set(["whereRaw", "orWhereRaw", "havingRaw", "orderByRaw", "joinRaw"]);

/** Modules imported or required anywhere in the file. */
export function importedModules(ast: t.File): Set<string> {
  const out = new Set<string>();
  walk(ast, (n) => {
    if (n.type === "ImportDeclaration") out.add(n.source.value);
    else if (n.type === "CallExpression" && n.callee.type === "Identifier" && n.callee.name === "require") {
      const s = stringValue(n.arguments[0] as Node);
      if (s) out.add(s);
    }
  });
  return out;
}

function driverOf(ctx: TemplateCtx, call: t.CallExpression, method: string): Driver | null {
  if (method === "$queryRawUnsafe" || method === "$executeRawUnsafe") return "prisma";
  const callee = unwrap(call.callee as Node) as t.MemberExpression;
  const recv = memberPath(callee.object) ?? [];
  if (method === "query" && recv.some((p) => /sequelize/i.test(p))) return "sequelize";
  const mods = importedModules(ctx.ast);
  const has = (...m: string[]) => m.some((x) => mods.has(x));
  if (KNEX_RAW.has(method)) return has("knex") ? "knex" : null;
  const families: Driver[] = [];
  if (has("pg", "pg-pool")) families.push("pg");
  if (has("mysql", "mysql2", "mysql2/promise")) families.push("mysql");
  if (has("sqlite3")) families.push("sqlite");
  if (has("knex")) families.push("knex");
  if (has("sequelize")) families.push("sequelize");
  if (families.length !== 1) return null;
  const d = families[0];
  if (d === "pg" && method === "query") return d;
  if (d === "mysql" && (method === "query" || method === "execute")) return d;
  if (d === "sqlite" && ["all", "get", "run", "each"].includes(method)) return d;
  if (d === "knex" && method === "raw") return d;
  if (d === "sequelize" && method === "query") return d;
  return null;
}

/** The string pieces of a template literal or a left-to-right string concatenation. */
export function stringParts(n: Node): Part[] | null {
  const u = unwrap(n);
  if (!u) return null;
  if (u.type === "StringLiteral") return [{ text: u.value }];
  if (u.type === "TemplateLiteral") {
    const out: Part[] = [];
    u.quasis.forEach((q, i) => {
      out.push({ text: q.value.cooked ?? q.value.raw });
      if (u.expressions[i]) out.push({ expr: u.expressions[i] as Node });
    });
    return out;
  }
  if (u.type === "BinaryExpression" && u.operator === "+") {
    const left = stringParts(u.left as Node);
    if (!left) return null;
    const r = unwrap(u.right);
    if (!r) return null;
    const right = r.type === "StringLiteral" || r.type === "TemplateLiteral" ? stringParts(r) : [{ expr: u.right as Node }];
    return right ? [...left, ...right] : null;
  }
  return null;
}

/** True when the left-most piece is a string, so `+` is concatenation from the start. */
function startsWithString(n: Node): boolean {
  let u = unwrap(n);
  while (u && u.type === "BinaryExpression" && u.operator === "+") u = unwrap(u.left as Node);
  return !!u && (u.type === "StringLiteral" || u.type === "TemplateLiteral");
}

const CONSTANT = /^([A-Z][A-Z0-9_]*)(\.[A-Za-z_$][\w$]*)*$|^\d+$/;
const VALUE_POSITION = /(=|<>|!=|<|>|\blike|\bin\s*\(|,|\(|\blimit|\boffset|\bvalues\s*\(|\bthen|\belse|\bwhen|\band|\bor|\bbetween)\s*$/i;

export interface Parameterised {
  sql: string;
  values: string[];
  /** For tagged templates: SQL pieces between the values. */
  pieces: string[];
}

/**
 * Replaces each inserted value (with any SQL quotes around it) by a placeholder. Returns null
 * when a value sits where a placeholder can't go (an identifier, a keyword, inside "..." or `...`).
 */
export function parameterise(parts: Part[], content: string, placeholder: (i: number) => string): Parameterised | null {
  let sql = "";
  const values: string[] = [];
  const pieces: string[] = [];
  let piece = "";
  let inStr: Part[] | null = null;
  let ident: string | null = null;
  const exprSrc = (e: Node) => {
    const s = src(content, e);
    return unwrap(e)?.type === "SequenceExpression" ? `(${s})` : s;
  };
  const flushValue = (v: string) => {
    values.push(v);
    sql += placeholder(values.length);
    pieces.push(piece);
    piece = "";
  };
  for (const p of parts) {
    if ("expr" in p) {
      if (ident) return null;
      if (inStr) {
        inStr.push(p);
        continue;
      }
      const s = src(content, p.expr);
      if (CONSTANT.test(s.trim())) {
        // A literal number is inlined; a named constant (often a table name) can't become a placeholder.
        const lit = unwrap(p.expr);
        const v = lit && lit.type === "NumericLiteral" ? String(lit.value) : null;
        if (v === null) return null;
        sql += v;
        piece += v;
        continue;
      }
      if (!VALUE_POSITION.test(sql)) return null;
      flushValue(exprSrc(p.expr));
      continue;
    }
    const text = p.text;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inStr) {
        if (c === "'" && text[i + 1] === "'") {
          inStr.push({ text: "'" });
          i++;
        } else if (c === "'") {
          const exprs = inStr.filter((x) => "expr" in x);
          if (exprs.length === 0) {
            const lit = "'" + inStr.map((x) => ("text" in x ? x.text.replace(/'/g, "''") : "")).join("") + "'";
            sql += lit;
            piece += lit;
          } else if (inStr.length === 1) {
            flushValue(exprSrc((inStr[0] as { expr: Node }).expr));
          } else {
            const tpl = inStr.map((x) => ("text" in x ? templateText(x.text) : "${" + src(content, x.expr) + "}")).join("");
            flushValue("`" + tpl + "`");
          }
          inStr = null;
        } else if (c === "\\") {
          return null; // backslash escapes differ between databases: leave it to a human
        } else {
          const last = inStr[inStr.length - 1];
          if (last && "text" in last) last.text += c;
          else inStr.push({ text: c });
        }
        continue;
      }
      if (ident) {
        if (c === ident) ident = null;
        sql += c;
        piece += c;
        continue;
      }
      if (c === "'") {
        inStr = [];
        continue;
      }
      if (c === '"' || c === "`") ident = c;
      if (c === "?" || (c === "$" && /\d/.test(text[i + 1] ?? ""))) return null; // already has placeholders
      sql += c;
      piece += c;
    }
  }
  if (inStr || ident) return null;
  if (values.length === 0) return null;
  pieces.push(piece);
  return { sql, values, pieces };
}

/** The new SQL string literal, keeping the original literal style where possible. */
function sqlLiteral(ctx: TemplateCtx, original: Node, sql: string): string {
  const u = unwrap(original);
  if (u?.type === "TemplateLiteral" || sql.includes("\n")) return "`" + templateText(sql) + "`";
  let first: Node | null = u;
  while (first && first.type === "BinaryExpression") first = unwrap(first.left as Node);
  const raw = first && first.type === "StringLiteral" ? (first.extra?.raw as string | undefined) : undefined;
  const q = raw && (raw[0] === "'" || raw[0] === '"') ? (raw[0] as "'" | '"') : ctx.style.quote;
  return quote(sql, { quote: q });
}

function identifiersIn(n: Node): string[] {
  const out = new Set<string>();
  walk(n, (x) => {
    if (x.type === "Identifier") out.add(x.name);
  });
  return [...out];
}

/** No identifier the values use is reassigned between `from` and `to`. */
function stableBetween(scope: Node, names: string[], from: number, to: number): boolean {
  let ok = true;
  walk(scope, (n) => {
    if ((n.start ?? 0) < from || (n.start ?? 0) > to) return;
    if (n.type === "AssignmentExpression" && n.left.type === "Identifier" && names.includes(n.left.name)) ok = false;
    if (n.type === "UpdateExpression" && n.argument.type === "Identifier" && names.includes(n.argument.name)) ok = false;
  });
  return ok;
}

export const sqlTemplate: Template = (ctx) => {
  const loc = locate(ctx, (n) => isCallTo(n, SQL_METHODS) && isMember(unwrap((n as t.CallExpression).callee as Node)));
  if (!loc) return null;
  const call = loc.node as t.CallExpression;
  const callee = unwrap(call.callee as Node) as t.MemberExpression;
  const method = propName(callee) ?? "";
  const driver = driverOf(ctx, call, method);
  if (!driver) return null;
  const arg0 = call.arguments[0] as Node | undefined;
  if (!arg0 || arg0.type === "SpreadElement") return null;

  // The SQL is either inline or in a variable declared once and used only here.
  let sqlNode: Node = arg0;
  let decl: t.VariableDeclarator | null = null;
  const scope = scopeOf(loc);
  if (unwrap(arg0)?.type === "Identifier") {
    const name = (unwrap(arg0) as t.Identifier).name;
    decl = soleDeclaration(ctx, scope, name);
    if (!decl || !decl.init || referenceCount(scope, name) !== 1) return null;
    sqlNode = decl.init as Node;
  }
  if (!startsWithString(sqlNode)) return null;
  const parts = stringParts(sqlNode);
  if (!parts) return null;
  const ph = driver === "pg" ? (i: number) => `$${i}` : () => "?";
  const p = parameterise(parts, ctx.content, ph);
  if (!p) return null;
  if (decl) {
    const names = identifiersInValues(sqlNode);
    if (!stableBetween(scope, names, decl.end ?? 0, call.start ?? 0)) return null;
  }

  const edits: Edit[] = [];
  const vals = `[${p.values.join(", ")}]`;
  if (driver === "prisma") {
    if (decl || call.arguments.length !== 1) return null;
    const newMethod = method === "$queryRawUnsafe" ? "$queryRaw" : "$executeRaw";
    const tpl = p.pieces.map((s, i) => templateText(s) + (i < p.values.length ? "${" + p.values[i] + "}" : "")).join("");
    edits.push({ start: callee.property.start ?? 0, end: call.end ?? 0, text: `${newMethod}\`${tpl}\`` });
    return {
      edits,
      summary: `Switches to Prisma's ${newMethod} tagged template, which sends each inserted value as a query parameter instead of pasting it into the SQL text.`,
      followUps: [],
    };
  }
  edits.push({ start: sqlNode.start ?? 0, end: sqlNode.end ?? 0, text: sqlLiteral(ctx, sqlNode, p.sql) });
  const arg1 = call.arguments[1] as Node | undefined;
  if (driver === "sequelize") {
    const opts = unwrap(arg1);
    if (!arg1) edits.push({ start: arg0.end ?? 0, end: arg0.end ?? 0, text: `, { replacements: ${vals} }` });
    else if (opts && opts.type === "ObjectExpression") {
      const keys = opts.properties.map((x) => (x.type === "ObjectProperty" && x.key.type === "Identifier" ? x.key.name : ""));
      if (keys.includes("replacements") || keys.includes("bind") || opts.properties.some((x) => x.type === "SpreadElement")) return null;
      const first = opts.properties[0];
      if (!first) edits.push({ start: opts.start ?? 0, end: opts.end ?? 0, text: `{ replacements: ${vals} }` });
      else if ((first.loc?.start.line ?? 0) > (opts.loc?.start.line ?? 0)) {
        const lineStartOff = ctx.content.lastIndexOf("\n", (first.start ?? 0) - 1) + 1;
        const indent = ctx.content.slice(lineStartOff, first.start ?? 0);
        if (indent.trim() !== "") return null;
        edits.push({ start: first.start ?? 0, end: first.start ?? 0, text: `replacements: ${vals},${ctx.style.eol}${indent}` });
      } else edits.push({ start: first.start ?? 0, end: first.start ?? 0, text: `replacements: ${vals}, ` });
    } else return null;
  } else {
    if (!arg1) edits.push({ start: arg0.end ?? 0, end: arg0.end ?? 0, text: `, ${vals}` });
    else {
      const a1 = unwrap(arg1);
      if (!a1 || (a1.type !== "FunctionExpression" && a1.type !== "ArrowFunctionExpression")) return null;
      edits.push({ start: arg1.start ?? 0, end: arg1.start ?? 0, text: `${vals}, ` });
    }
  }
  const style = driver === "pg" ? "numbered placeholders ($1, $2…)" : driver === "sequelize" ? "`?` placeholders and Sequelize `replacements`" : "`?` placeholders";
  return {
    edits,
    summary: `Turns the query into a parameterised query with ${style}: the database receives the user value${p.values.length > 1 ? "s" : ""} separately, so ${p.values.length > 1 ? "they" : "it"} can no longer change the SQL.`,
    followUps: [],
  };
};

/** Identifiers used by the inserted expressions of a built string. */
function identifiersInValues(sqlNode: Node): string[] {
  const parts = stringParts(sqlNode) ?? [];
  return parts.flatMap((p) => ("expr" in p ? identifiersIn(p.expr) : []));
}


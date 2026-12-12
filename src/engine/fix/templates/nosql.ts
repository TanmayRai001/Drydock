/**
 * inject.nosql: a `$where` JavaScript string that is a plain AND of `this.field <op> value`
 * comparisons becomes the equivalent query operators; a request field used as a filter value
 * is forced to a string; a whole request body used as a filter becomes an explicit pick of the
 * fields the handler already reads.
 */
import { parseExpression } from "@babel/parser";
import type * as t from "@babel/types";
import { isCall, isMember, keyName, memberPath, propName, unwrap } from "../../detectors/code/ast";
import { src, walk, type Node } from "../ast";
import { locate, scopeOf } from "./common";
import { stringParts } from "./sql";
import type { Template, TemplateCtx, TemplateResult } from "./types";

const MONGO_METHODS = new Set([
  "find", "findOne", "findOneAndUpdate", "findOneAndDelete", "findOneAndReplace", "findOneAndRemove", "updateOne",
  "updateMany", "update", "deleteOne", "deleteMany", "remove", "countDocuments", "count", "replaceOne",
]);
const OPS: Record<string, string | null> = { "==": null, "===": null, "!=": "$ne", "!==": "$ne", ">": "$gt", "<": "$lt", ">=": "$gte", "<=": "$lte" };
const FLIP: Record<string, string> = { ">": "<", "<": ">", ">=": "<=", "<=": ">=" };
const NUMERIC_CALL = /^(Number|parseInt|parseFloat|Math\.\w+)$/;

interface Cond {
  field: string;
  op: string;
  value: string;
}

function isNumericExpr(ctx: TemplateCtx, e: Node, scope: Node, depth = 0): boolean {
  const u = unwrap(e);
  if (!u || depth > 4) return false;
  if (u.type === "NumericLiteral") return true;
  if (u.type === "CallExpression") return NUMERIC_CALL.test(memberPath(u.callee)?.join(".") ?? "");
  if (u.type === "Identifier") {
    // const parsedUserId = parseInt(userId), in this function or the module
    let init: Node | null = null;
    for (const root of [scope, ctx.ast as Node]) {
      walk(root, (n) => {
        if (!init && n.type === "VariableDeclarator" && n.id.type === "Identifier" && n.id.name === u.name && n.init) init = n.init as Node;
      });
      if (init) break;
    }
    return !!init && isNumericExpr(ctx, init, scope, depth + 1);
  }
  return false;
}

/** `this.a == ${x} && this.b > '${y}'` -> conditions, or null if it's anything more complex. */
function whereConditions(ctx: TemplateCtx, value: Node, scope: Node): Cond[] | null {
  const parts = stringParts(value);
  if (!parts) return null;
  const exprs: Node[] = [];
  let code = "";
  for (const p of parts) {
    if ("text" in p) code += p.text;
    else {
      code += `__scP${exprs.length}__`;
      exprs.push(p.expr);
    }
  }
  if (exprs.length === 0) return null;
  let ast: t.Expression;
  try {
    ast = parseExpression(code) as t.Expression;
  } catch {
    return null;
  }
  const out: Cond[] = [];
  const valueOf = (n: Node, op: string): string | null => {
    const numeric = op !== "==" && op !== "===" && op !== "!=" && op !== "!==";
    if (n.type === "Identifier" || n.type === "StringLiteral") {
      const name = n.type === "Identifier" ? n.name : n.value;
      const m = /^__scP(\d+)__$/.exec(name);
      if (!m) return n.type === "StringLiteral" ? JSON.stringify(n.value) : null;
      const e = exprs[Number(m[1])];
      const s = src(ctx.content, e);
      if (isNumericExpr(ctx, e, scope)) return s;
      // JS compares this.n > '5' as numbers; unquoted values were numbers too.
      if (numeric || n.type === "Identifier") return `Number(${s})`;
      return `String(${s})`;
    }
    if (n.type === "NumericLiteral") return String(n.value);
    return null;
  };
  const field = (n: Node): string | null => {
    if (n.type !== "MemberExpression" || n.object.type !== "ThisExpression") return null;
    if (!n.computed && n.property.type === "Identifier") return n.property.name;
    if (n.property.type === "StringLiteral") return n.property.value;
    return null;
  };
  const visit = (n: Node): boolean => {
    if (n.type === "LogicalExpression" && n.operator === "&&") return visit(n.left as Node) && visit(n.right as Node);
    if (n.type !== "BinaryExpression" || !(n.operator in OPS)) return false;
    let f = field(n.left as Node);
    let op: string = n.operator;
    let v: Node = n.right as Node;
    if (!f) {
      f = field(n.right as Node);
      op = FLIP[op] ?? op;
      v = n.left as Node;
    }
    if (!f) return false;
    const val = valueOf(v, op);
    if (val === null) return false;
    out.push({ field: f, op, value: val });
    return true;
  };
  if (!visit(ast as Node)) return null;
  // Every interpolated value must have been used exactly once.
  const used = (code.match(/__scP\d+__/g) ?? []).length;
  return used === exprs.length ? out : null;
}

function keyText(k: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k);
}

function operatorProps(conds: Cond[]): string | null {
  const by = new Map<string, Cond[]>();
  for (const c of conds) by.set(c.field, [...(by.get(c.field) ?? []), c]);
  const props: string[] = [];
  for (const [f, cs] of by) {
    const eq = cs.filter((c) => OPS[c.op] === null);
    if (eq.length > 1 || (eq.length === 1 && cs.length > 1)) return null;
    if (eq.length === 1) props.push(`${keyText(f)}: ${eq[0].value}`);
    else {
      const ops = cs.map((c) => OPS[c.op] as string);
      if (new Set(ops).size !== ops.length) return null;
      props.push(`${keyText(f)}: { ${cs.map((c) => `${OPS[c.op]}: ${c.value}`).join(", ")} }`);
    }
  }
  return props.join(", ");
}

function whereFix(ctx: TemplateCtx): TemplateResult | null {
  const loc = locate(ctx, (n) => n.type === "ObjectProperty" && keyName(n) === "$where");
  if (!loc) return null;
  const prop = loc.node as t.ObjectProperty;
  const conds = whereConditions(ctx, prop.value as Node, scopeOf(loc));
  if (!conds || conds.length === 0) return null;
  const text = operatorProps(conds);
  if (!text) return null;
  return {
    edits: [{ start: prop.start ?? 0, end: prop.end ?? 0, text }],
    summary: "Replaces the $where JavaScript string with the same comparison written as normal MongoDB query operators, so request data is only ever compared, never run as code.",
    followUps: ["Check the field types: the patch reads values compared with < or > as numbers and quoted values as strings, matching how the old JavaScript compared them."],
  };
}

function mongoCall(n: Node): n is t.CallExpression {
  if (!isCall(n)) return false;
  const c = unwrap(n.callee as Node);
  return !!c && isMember(c) && MONGO_METHODS.has(propName(c) ?? "");
}

function fieldFix(ctx: TemplateCtx): TemplateResult | null {
  const m = /^Database filter field "([^"]+)"/.exec(ctx.finding.title);
  if (!m) return null;
  const key = m[1];
  const loc = locate(ctx, (n) => mongoCall(n) && unwrap((n as t.CallExpression).arguments[0] as Node)?.type === "ObjectExpression");
  if (!loc) return null;
  const filter = unwrap((loc.node as t.CallExpression).arguments[0] as Node) as t.ObjectExpression;
  const prop = filter.properties.find((p) => p.type === "ObjectProperty" && keyName(p) === key) as t.ObjectProperty | undefined;
  if (!prop) return null;
  const valueText = src(ctx.content, prop.value as Node);
  // The same request value used as a filter in other queries of this function: fix them all,
  // otherwise the next query would be reported instead.
  const edits: { start: number; end: number; text: string }[] = [];
  walk(scopeOf(loc), (n) => {
    if (!mongoCall(n)) return;
    const f = unwrap(n.arguments[0] as Node);
    if (!f || f.type !== "ObjectExpression") return;
    for (const p of f.properties) {
      if (p.type !== "ObjectProperty" || (keyName(p) ?? "").startsWith("$")) continue;
      const v = p.value as Node;
      if (src(ctx.content, v) !== valueText) continue;
      if (p.shorthand) edits.push({ start: p.start ?? 0, end: p.end ?? 0, text: `${keyName(p)}: String(${valueText})` });
      else edits.push({ start: v.start ?? 0, end: v.end ?? 0, text: `String(${valueText})` });
    }
  });
  if (edits.length === 0) return null;
  return {
    edits,
    summary: `Forces ${valueText} to a plain string before it is used in the query, so a JSON body can't send an operator object such as {"$ne": null} in its place.`,
    followUps: [`If "${key}" is stored as a number, use Number(${valueText}) instead of String().`],
  };
}

function wholeBodyFix(ctx: TemplateCtx): TemplateResult | null {
  if (!/^Database filter taken directly from/.test(ctx.finding.title)) return null;
  const loc = locate(ctx, (n) => mongoCall(n));
  if (!loc) return null;
  const call = loc.node as t.CallExpression;
  const arg = unwrap(call.arguments[0] as Node);
  const p = arg && isMember(arg) ? memberPath(arg) : null;
  if (!arg || !p || p.length !== 2) return null;
  const base = p.join(".");
  // Fields the handler reads from the same object elsewhere: req.body.email, const { email } = req.body
  const fields = new Set<string>();
  walk(scopeOf(loc), (n) => {
    if (isMember(n) && memberPath(n.object)?.join(".") === base) {
      const f = propName(n);
      if (f) fields.add(f);
    }
    if (n.type === "VariableDeclarator" && n.id.type === "ObjectPattern" && n.init && memberPath(n.init)?.join(".") === base) {
      for (const pr of n.id.properties) if (pr.type === "ObjectProperty") fields.add(keyName(pr) ?? "");
    }
  });
  fields.delete("");
  if (fields.size === 0 || fields.size > 6) return null;
  const text = `{ ${[...fields].map((f) => `${keyText(f)}: String(${base}${/^[A-Za-z_$][\w$]*$/.test(f) ? "." + f : `[${JSON.stringify(f)}]`})`).join(", ")} }`;
  return {
    edits: [{ start: arg.start ?? 0, end: arg.end ?? 0, text }],
    summary: `Builds the filter from the fields the handler expects (${[...fields].join(", ")}), each forced to a string, instead of passing the whole request object to the database.`,
    followUps: ["Check the picked fields are the ones this query should match on."],
  };
}

export const nosqlTemplate: Template = (ctx) => {
  if (/\$where/.test(ctx.finding.title)) return whereFix(ctx);
  return fieldFix(ctx) ?? wholeBodyFix(ctx);
};

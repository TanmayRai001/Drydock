import type * as t from "@babel/types";
import { isCall, isMember, keyName, memberPath, propName, rootIdent, stringValue, unwrap, type Node } from "../ast";
import type { FileCtx, FnCtx, Taint } from "../model";
import { flowTo, isGuarded, isSafeExpr, shapeOf } from "../taint";

export type CallNode = t.CallExpression | t.OptionalCallExpression;

export function asCall(n: Node): CallNode | null {
  return isCall(n) ? n : null;
}

/** Property `name` of an object literal argument, if present. */
export function objProp(obj: Node | null | undefined, name: string): t.ObjectProperty | null {
  const o = unwrap(obj);
  if (!o || o.type !== "ObjectExpression") return null;
  for (const p of o.properties) {
    if (p.type === "ObjectProperty" && keyName(p) === name) return p;
  }
  return null;
}

/** Literal value of an object property: string, boolean, number, or undefined if not literal. */
export function literalValue(n: Node | null | undefined): string | boolean | number | null | undefined {
  const u = unwrap(n);
  if (!u) return undefined;
  if (u.type === "BooleanLiteral") return u.value;
  if (u.type === "NumericLiteral") return u.value;
  if (u.type === "NullLiteral") return null;
  const s = stringValue(u);
  return s === null ? undefined : s;
}

/** Module a callee comes from: `exec` imported from child_process, `cp.exec`, `require("child_process").exec`. */
export function calleeModule(c: CallNode | t.NewExpression, fc: FileCtx, fn?: FnCtx): { source: string; method: string } | null {
  const callee = unwrap(c.callee as Node);
  if (!callee) return null;
  const root = rootIdent(callee);
  if (fn && root && fn.scope.shadows(root)) return null;
  if (callee.type === "Identifier") {
    const imp = fc.moduleOf(callee.name);
    return imp ? { source: imp.source, method: imp.imported === "default" || imp.imported === "*" ? callee.name : imp.imported } : null;
  }
  if (isMember(callee)) {
    const method = propName(callee);
    if (!method) return null;
    const obj = unwrap(callee.object);
    if (obj && obj.type === "Identifier") {
      const imp = fc.moduleOf(obj.name);
      if (imp) return { source: imp.source, method };
    }
    if (obj && isCall(obj)) {
      const rc = unwrap(obj.callee as Node);
      const src = stringValue(obj.arguments[0] as Node);
      if (rc && rc.type === "Identifier" && rc.name === "require" && src !== null) return { source: src, method };
    }
  }
  return null;
}

export function moduleIs(source: string | undefined, ...names: string[]): boolean {
  if (!source) return false;
  const s = source.replace(/^node:/, "");
  return names.includes(s);
}

/** Text used as a label for the sink: `db.query(…)`. */
export function sinkLabel(c: CallNode | t.NewExpression, fc: FileCtx): string {
  return `${fc.text(c.callee as Node, 50)}(…)`;
}

export function confidenceFor(x: Taint, fn: FnCtx): "high" | "medium" {
  return isGuarded(x, fn) ? "medium" : "high";
}

/** Report helper for a taint reaching a sink. */
export function tracedFlow(x: Taint, label: string, sink: Node, fc: FileCtx) {
  return flowTo(x, label, sink, fc);
}

/** First part of a built string we could not prove safe, for titles: `${id}` -> "id". */
export function unsafePart(n: Node | null | undefined, fn: FnCtx, fc: FileCtx): string | null {
  const s = shapeOf(n, fn, fc);
  if (s && s.built && s.unsafe.length) return fc.text(s.unsafe[0], 40);
  return null;
}

/** Non-literal and not provably safe. */
export function isDynamic(n: Node | null | undefined, fn: FnCtx, fc: FileCtx): boolean {
  return !!unwrap(n) && !isSafeExpr(n, fn, fc);
}

export function resRoot(c: CallNode, fn: FnCtx): string | null {
  const callee = unwrap(c.callee as Node);
  if (!callee || !isMember(callee)) return null;
  const root = rootIdent(callee.object);
  return root && fn.resNames.has(root) ? root : null;
}

export function pathOf(n: Node | null | undefined): string {
  const p = memberPath(n);
  return p ? p.join(".") : "";
}

/** Literal text at the start of a URL expression before any dynamic part ("" when it starts dynamic). */
export function leadingLiteral(n: Node | null | undefined, fn: FnCtx, depth = 0): string {
  const u = unwrap(n);
  if (!u || depth > 6) return "";
  if (u.type === "StringLiteral") return u.value;
  if (u.type === "TemplateLiteral") {
    const first = u.quasis[0]?.value.cooked ?? "";
    return u.expressions.length ? first : u.quasis.map((q) => q.value.cooked ?? "").join("");
  }
  if (u.type === "BinaryExpression" && u.operator === "+") return leadingLiteral(u.left as Node, fn, depth + 1);
  if (u.type === "NewExpression") {
    const c = unwrap(u.callee as Node);
    if (c && c.type === "Identifier" && c.name === "URL") return leadingLiteral(u.arguments[0] as Node, fn, depth + 1);
  }
  if (u.type === "Identifier") {
    const def = fn.scope.lookup(u.name)?.def;
    if (def) return leadingLiteral(def, fn, depth + 1);
  }
  return "";
}

/** A URL whose host is fixed by the code: "/path" (not "//"), "https://host/...". */
export function hostIsFixed(prefix: string): boolean {
  if (/^\/(?![\/\\])/.test(prefix)) return true;
  if (/^https?:\/\/[^\/\\?#]+[\/?#]/i.test(prefix)) return true;
  if (/^[.]{1,2}\//.test(prefix)) return true;
  if (/^[?#]/.test(prefix)) return true;
  return false;
}

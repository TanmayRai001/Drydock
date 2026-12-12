import type * as t from "@babel/types";

export type Node = t.Node;
export type Expr = t.Expression;

/** Remove TS wrappers, non-null assertions and parentheses that do not change runtime meaning. */
export function unwrap(n: Node | null | undefined): Node | null {
  let cur: Node | null | undefined = n;
  while (cur) {
    switch (cur.type) {
      case "TSAsExpression":
      case "TSSatisfiesExpression":
      case "TSNonNullExpression":
      case "TSTypeAssertion":
      case "TypeCastExpression":
      case "ParenthesizedExpression":
        cur = cur.expression;
        continue;
      default:
        return cur;
    }
  }
  return null;
}

export function isMember(n: Node | null | undefined): n is t.MemberExpression | t.OptionalMemberExpression {
  return !!n && (n.type === "MemberExpression" || n.type === "OptionalMemberExpression");
}

export function isCall(n: Node | null | undefined): n is t.CallExpression | t.OptionalCallExpression {
  return !!n && (n.type === "CallExpression" || n.type === "OptionalCallExpression");
}

export function isFunction(n: Node | null | undefined): n is t.Function {
  return (
    !!n &&
    (n.type === "FunctionDeclaration" ||
      n.type === "FunctionExpression" ||
      n.type === "ArrowFunctionExpression" ||
      n.type === "ObjectMethod" ||
      n.type === "ClassMethod" ||
      n.type === "ClassPrivateMethod")
  );
}

/** Static property name of a member expression (`a.b` -> "b", `a["b"]` -> "b"), else null. */
export function propName(m: t.MemberExpression | t.OptionalMemberExpression): string | null {
  const p = m.property;
  if (!m.computed && p.type === "Identifier") return p.name;
  if (p.type === "StringLiteral") return p.value;
  if (p.type === "PrivateName") return null;
  return null;
}

/** Key name of an object property, if static. */
export function keyName(p: t.ObjectProperty | t.ObjectMethod): string | null {
  const k = p.key;
  if (k.type === "Identifier" && !p.computed) return k.name;
  if (k.type === "StringLiteral") return k.value;
  return null;
}

/**
 * Dotted name of a static member chain: `req.query.id` -> ["req","query","id"].
 * Returns null when the chain contains computed non-literal parts or calls.
 */
export function memberPath(n: Node | null | undefined): string[] | null {
  const parts: string[] = [];
  let cur = unwrap(n);
  while (cur && isMember(cur)) {
    const name = propName(cur);
    if (name === null) return null;
    parts.unshift(name);
    cur = unwrap(cur.object);
  }
  if (cur && cur.type === "Identifier") {
    parts.unshift(cur.name);
    return parts;
  }
  if (cur && cur.type === "ThisExpression") {
    parts.unshift("this");
    return parts;
  }
  return null;
}

/** Base identifier of a member/call chain: `res.status(500).send` -> "res". */
export function rootIdent(n: Node | null | undefined): string | null {
  let cur = unwrap(n);
  for (;;) {
    if (!cur) return null;
    if (cur.type === "Identifier") return cur.name;
    if (isMember(cur)) cur = unwrap(cur.object);
    else if (isCall(cur)) cur = unwrap(cur.callee as Node);
    else return null;
  }
}

/** Name of the called function: `exec(...)` -> "exec", `a.b.exec(...)` -> "exec". */
export function calleeName(c: t.CallExpression | t.OptionalCallExpression | t.NewExpression): string | null {
  const callee = unwrap(c.callee as Node);
  if (!callee) return null;
  if (callee.type === "Identifier") return callee.name;
  if (isMember(callee)) return propName(callee);
  return null;
}

export function isStringLike(n: Node | null | undefined): boolean {
  const u = unwrap(n);
  return !!u && (u.type === "StringLiteral" || (u.type === "TemplateLiteral" && u.expressions.length === 0));
}

/** Literal string value of a string literal or expression-free template. */
export function stringValue(n: Node | null | undefined): string | null {
  const u = unwrap(n);
  if (!u) return null;
  if (u.type === "StringLiteral") return u.value;
  if (u.type === "TemplateLiteral" && u.expressions.length === 0) return u.quasis.map((q) => q.value.cooked ?? q.value.raw).join("");
  return null;
}

export function isLiteral(n: Node | null | undefined): boolean {
  const u = unwrap(n);
  if (!u) return false;
  switch (u.type) {
    case "StringLiteral":
    case "NumericLiteral":
    case "BooleanLiteral":
    case "NullLiteral":
    case "RegExpLiteral":
    case "BigIntLiteral":
      return true;
    case "TemplateLiteral":
      return u.expressions.length === 0;
    case "Identifier":
      return u.name === "undefined";
    default:
      return false;
  }
}

/** Splits an identifier into lower-case words: `userPasswordHash` -> ["user","password","hash"]. */
export function identWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-$.]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

export function lineOf(n: Node): number {
  return n.loc?.start.line ?? 1;
}

import type * as t from "@babel/types";
import type { FlowStep } from "../../types";
import { calleeName, isCall, isLiteral, isMember, memberPath, propName, unwrap, type Node } from "./ast";
import type { FileCtx, FnCtx, SinkContext, SourceKind, StrShape, Taint, VarState } from "./model";

const MAX_TAINTS = 3;
const REQ_FIELDS: Record<string, SourceKind> = {
  query: "query",
  body: "body",
  params: "params",
  headers: "headers",
  cookies: "cookies",
  signedCookies: "cookies",
  files: "upload", // express-fileupload: uploaded file contents and names
};
const EVENT_FIELDS = new Set(["body", "queryStringParameters", "pathParameters", "multiValueQueryStringParameters"]);

/** Methods that return (part of) their receiver unchanged in terms of attacker control. */
const PASS_METHODS = new Set([
  "trim", "trimStart", "trimEnd", "trimLeft", "trimRight", "toString", "toLowerCase", "toUpperCase",
  "toLocaleLowerCase", "toLocaleUpperCase", "slice", "substring", "substr", "split", "join", "concat",
  "padStart", "padEnd", "normalize", "get", "getAll", "at", "flat", "valueOf",
]);
/** Free functions / static methods whose result carries the taint of any argument. */
const PASS_FUNCS = new Set([
  "String", "decodeURIComponent", "decodeURI", "unescape", "JSON.parse", "path.join", "path.resolve",
  "path.normalize", "path.posix.join", "path.posix.resolve", "path.win32.join", "Object.assign", "util.format",
  "format", "join", "resolve", "trunc", "truncate", "utils.trunc", "_.truncate",
]);
/** Encoders: keep taint but mark it safe for some contexts only. */
const ENCODERS: Record<string, SinkContext[]> = {
  encodeURIComponent: ["xss", "redirect", "path", "command"],
  encodeURI: ["xss"],
};

/** Calls whose result is safe to put anywhere (numbers, booleans, sanitisers). Used by isSafeExpr. */
const SAFE_CALLS = new Set([
  "parseInt", "parseFloat", "Number", "Boolean", "isNaN", "isFinite", "Math", "Date.now", "toFixed",
  "sanitize", "sanitizeHtml", "escapeHtml", "escape", "xss", "encode", "encodeHTML", "htmlEscape", "escapeHTML",
  "basename", "ObjectId", "isValidObjectId", "uuid", "uuidv4", "randomUUID", "nanoid", "toISOString",
  "escapeId", "format", "length", "typeof", "count", "indexOf",
  // Serialisers / renderers whose output escapes its input (React SSR, QR/SVG generators, syntax highlighters).
  "stringify", "renderToString", "renderToStaticMarkup", "renderSVG", "toSVG", "highlight", "codeToHtml",
]);

export function isRequestName(fn: FnCtx, name: string | null): boolean {
  return !!name && fn.reqNames.has(name);
}

function newTaint(kind: SourceKind, node: Node, fc: FileCtx, whole: boolean): Taint {
  const label = fc.text(node, 60);
  return { kind, label, steps: [fc.step("source", label, node)], whole, vars: [label], cleared: [], fresh: true };
}

/** If `node` itself is a user-input source, return a fresh taint for it. */
export function sourceAt(node: Node, fn: FnCtx, fc: FileCtx): Taint | null {
  const n = unwrap(node);
  if (!n) return null;
  if (isMember(n)) {
    const path = memberPath(n);
    if (!path) return null;
    const [a, b, c] = path;
    if (path.length === 2 && fn.reqNames.has(a) && REQ_FIELDS[b]) return newTaint(REQ_FIELDS[b], n, fc, true);
    if (path.length === 3 && (a === "ctx" || a === "context") && b === "request" && REQ_FIELDS[c])
      return newTaint(REQ_FIELDS[c], n, fc, true);
    if (path.length === 2 && (a === "ctx" || a === "context") && (b === "query" || b === "params"))
      return newTaint(REQ_FIELDS[b], n, fc, true);
    if (path.length === 2 && fn.eventNames.has(a) && EVENT_FIELDS.has(b)) return newTaint("event", n, fc, true);
    if (path.length === 2 && fn.propsNames.has(a) && (b === "params" || b === "searchParams"))
      return newTaint(b === "params" ? "params" : "query", n, fc, true);
    // Angular router input: this.route.snapshot.queryParams / .params
    const last = path[path.length - 1];
    if ((last === "queryParams" || last === "queryParamMap") && path.length >= 2 && path.includes("snapshot"))
      return newTaint("query", n, fc, true);
    // Client-side URL fragments (DOM XSS).
    const tail = path.slice(-2).join(".");
    if (
      (tail === "location.hash" || tail === "location.search") &&
      (path.length === 2 || path[0] === "window" || path[0] === "document")
    )
      return newTaint("dom", n, fc, false);
    return null;
  }
  if (isCall(n)) {
    const callee = unwrap(n.callee as Node);
    if (callee && isMember(callee)) {
      const m = propName(callee);
      const obj = unwrap(callee.object);
      const objName = obj && obj.type === "Identifier" ? obj.name : null;
      if (objName && fn.reqNames.has(objName)) {
        if (m === "param") return newTaint("query", n, fc, false);
        if (m === "get" || m === "header") return newTaint("headers", n, fc, false);
        if (m === "json" || m === "formData") return newTaint("body", n, fc, true);
        if (m === "text") return newTaint("body", n, fc, false);
      }
      if ((m === "get" || m === "getAll") && obj) {
        // searchParams.get("x"), url.searchParams.get("x"), request.nextUrl.searchParams.get("x")
        const isSp = (isMember(obj) && propName(obj) === "searchParams") || (obj.type === "Identifier" && /^(searchParams|urlSearchParams|query[pP]arams)$/.test(obj.name));
        if (isSp) return newTaint("query", n, fc, false);
      }
    } else if (callee && callee.type === "Identifier") {
      if (callee.name === "useSearchParams") return newTaint("query", n, fc, true);
      if (callee.name === "useParams") return newTaint("params", n, fc, true);
    }
  }
  return null;
}

function dedupe(ts: Taint[]): Taint[] {
  const out: Taint[] = [];
  for (const x of ts) {
    if (out.length >= MAX_TAINTS) break;
    if (!out.some((o) => o.label === x.label && o.steps.length === x.steps.length)) out.push(x);
  }
  return out;
}

function withCleared(ts: Taint[], ctxs: SinkContext[]): Taint[] {
  return ts.map((x) => ({ ...x, cleared: [...new Set([...x.cleared, ...ctxs])] }));
}

function calleeKey(c: t.CallExpression | t.OptionalCallExpression | t.NewExpression): string | null {
  const callee = unwrap(c.callee as Node);
  if (!callee) return null;
  if (callee.type === "Identifier") return callee.name;
  const p = memberPath(callee);
  return p ? p.join(".") : null;
}

/** Taints carried by an expression at the current program point. */
export function taintOf(node: Node | null | undefined, fn: FnCtx, fc: FileCtx, depth = 0): Taint[] {
  const n = unwrap(node);
  if (!n || depth > 40) return [];
  const src = sourceAt(n, fn, fc);
  if (src) return [src];
  const rec = (x: Node | null | undefined) => taintOf(x, fn, fc, depth + 1);
  switch (n.type) {
    case "Identifier": {
      const st = fn.scope.lookup(n.name);
      return st ? st.taints.map((x) => ({ ...x, fresh: false })) : [];
    }
    case "MemberExpression":
    case "OptionalMemberExpression": {
      const name = propName(n);
      if (name === "length") return [];
      const base = rec(n.object);
      return base.map((x) => {
        if (x.whole && name && x.steps.length === 1) {
          // A whole request object bound earlier (`({ params }) =>`): name the field we read.
          const label = `${x.label}.${name}`;
          return { ...x, label, whole: false, vars: [...x.vars, label], steps: [{ ...x.steps[0], label }] };
        }
        if (!x.fresh) return { ...x, whole: false };
        // Extend the label of a source we are still describing: req.query -> req.query.id
        const label = fc.text(n, 60);
        const steps = [{ ...x.steps[0], label }, ...x.steps.slice(1)];
        return { ...x, label, steps, vars: [...x.vars, label], whole: false };
      });
    }
    case "TemplateLiteral":
      return dedupe(n.expressions.flatMap((e) => rec(e)));
    case "TaggedTemplateExpression": {
      const tag = memberPath(n.tag);
      return tag && tag.join(".") === "String.raw" ? rec(n.quasi) : [];
    }
    case "BinaryExpression":
      return n.operator === "+" ? dedupe([...rec(n.left), ...rec(n.right)]) : [];
    case "LogicalExpression":
      return dedupe([...rec(n.left), ...rec(n.right)]);
    case "ConditionalExpression": {
      // allowed.includes(x) ? x : "default"  -> the consequent was checked against an allow-list
      // (also a.includes(x) || re.test(x) ? x : "default", when every part checks the same x)
      const checked = (test: Node | null | undefined, depth: number): boolean => {
        if (!test || depth > 5) return false;
        if (test.type === "LogicalExpression") return test.operator === "||" && checked(unwrap(test.left as Node), depth + 1) && checked(unwrap(test.right as Node), depth + 1);
        if (!isCall(test) || !["includes", "has", "test"].includes(calleeName(test) ?? "")) return false;
        const arg = test.arguments[0] as Node | undefined;
        return !!arg && fc.text(arg, 200) === fc.text(n.consequent, 200);
      };
      if (checked(unwrap(n.test), 0)) return rec(n.alternate);
      return dedupe([...rec(n.consequent), ...rec(n.alternate)]);
    }
    case "AwaitExpression":
      return rec(n.argument);
    case "SequenceExpression":
      return rec(n.expressions[n.expressions.length - 1]);
    case "AssignmentExpression":
      return rec(n.right);
    case "SpreadElement":
      return rec(n.argument);
    case "ObjectExpression": {
      const out: Taint[] = [];
      for (const p of n.properties) {
        if (p.type === "SpreadElement") out.push(...rec(p.argument));
        else if (p.type === "ObjectProperty") out.push(...rec(p.value).map((x) => ({ ...x, whole: false })));
      }
      return dedupe(out);
    }
    case "ArrayExpression":
      return dedupe(n.elements.flatMap((e) => (e ? rec(e).map((x) => ({ ...x, whole: false })) : [])));
    case "NewExpression": {
      const key = calleeKey(n);
      if (key === "URL" || key === "String" || key === "URLSearchParams") return rec(n.arguments[0] as Node);
      return [];
    }
    case "CallExpression":
    case "OptionalCallExpression": {
      const key = calleeKey(n);
      const name = calleeName(n);
      const callee = unwrap(n.callee as Node);
      if (key && ENCODERS[key]) return withCleared(rec(n.arguments[0] as Node), ENCODERS[key]);
      // A Buffer (and any string made from it) can't be a MongoDB operator object.
      if (key === "Buffer.from") return withCleared(dedupe(n.arguments.flatMap((a) => rec(a as Node))), ["nosql"]);
      // ...but parsing text gives objects again.
      if (key === "JSON.parse") return rec(n.arguments[0] as Node).map((x) => ({ ...x, cleared: x.cleared.filter((c) => c !== "nosql") }));
      if (key && PASS_FUNCS.has(key)) {
        // `join`/`resolve`/`format` alone are only pass-through when imported from path/util.
        if ((key === "join" || key === "resolve" || key === "format") && !fc.moduleOf(key)?.source.match(/^(node:)?(path|util)$/))
          return [];
        return dedupe(n.arguments.flatMap((a) => rec(a as Node)));
      }
      if (callee && isMember(callee) && name && PASS_METHODS.has(name)) {
        const out = rec(callee.object).map((x) => ({ ...x, whole: false }));
        if (name === "concat") out.push(...n.arguments.flatMap((a) => rec(a as Node)));
        return dedupe(out);
      }
      return [];
    }
    default:
      return [];
  }
}

/** Contexts where attacker-controlled headers/cookies matter (a victim's browser cannot set them for XSS/redirects). */
function kindApplies(kind: SourceKind, ctx: SinkContext): boolean {
  if (kind === "headers" || kind === "cookies") return ctx !== "xss" && ctx !== "redirect";
  if (kind === "dom") return ctx === "xss" || ctx === "redirect" || ctx === "code";
  // Upload objects also carry server-chosen temp paths, so they are not treated as path input.
  if (kind === "upload") return ctx !== "path" && ctx !== "redirect";
  return true;
}

/** First taint of `node` that is relevant for the given sink context. */
export function taintFor(node: Node | null | undefined, ctx: SinkContext, fn: FnCtx, fc: FileCtx): Taint | null {
  for (const x of taintOf(node, fn, fc)) {
    if (x.cleared.includes(ctx)) continue;
    if (!kindApplies(x.kind, ctx)) continue;
    return x;
  }
  return null;
}

/** True when a validation call mentioned any variable the taint travelled through. */
export function isGuarded(x: Taint, fn: FnCtx): boolean {
  for (let f: FnCtx | null = fn; f; f = f.parent) {
    for (const v of x.vars) if (f.guards.has(v)) return true;
  }
  return false;
}

/** True when `typeof` was checked on the value or any variable it travelled through. */
export function isTypeChecked(x: Taint, fn: FnCtx): boolean {
  for (let f: FnCtx | null = fn; f; f = f.parent) {
    for (const v of x.vars) if (f.typeChecked.has(v)) return true;
  }
  return false;
}

/** Build the flow for a finding: the taint's steps plus the sink. Never invents steps. */
export function flowTo(x: Taint, sinkLabel: string, sinkNode: Node, fc: FileCtx): FlowStep[] {
  let steps = x.steps.slice();
  if (steps.length > 8) steps = [steps[0], ...steps.slice(-7)];
  return [...steps, fc.step("sink", sinkLabel, sinkNode)];
}

/** Provably not attacker-controlled: literals, numbers, constants, env config, sanitiser results. */
export function isSafeExpr(node: Node | null | undefined, fn: FnCtx, fc: FileCtx, depth = 0): boolean {
  const n = unwrap(node);
  if (!n || depth > 30) return false;
  const rec = (x: Node | null | undefined) => isSafeExpr(x, fn, fc, depth + 1);
  if (isLiteral(n)) return true;
  switch (n.type) {
    case "TemplateLiteral":
      return n.expressions.every((e) => rec(e));
    case "Identifier": {
      const st: VarState | undefined = fn.scope.lookup(n.name);
      if (st) return st.safe && st.taints.length === 0;
      return /^[A-Z][A-Z0-9_]*$/.test(n.name) && n.name.length > 1;
    }
    case "BinaryExpression":
      if (n.operator === "+") return rec(n.left) && rec(n.right);
      return true; // arithmetic, comparison, instanceof, in -> number or boolean
    case "UnaryExpression":
      return n.operator !== "void" ? true : rec(n.argument);
    case "UpdateExpression":
      return true;
    case "LogicalExpression":
      return rec(n.left) && rec(n.right);
    case "ConditionalExpression":
      return rec(n.consequent) && rec(n.alternate);
    case "AwaitExpression":
      return rec(n.argument);
    case "MemberExpression":
    case "OptionalMemberExpression": {
      const p = memberPath(n);
      if (p && p[0] === "process" && p[1] === "env") return true;
      if (propName(n) === "length") return true;
      if (p && p.length >= 2 && /^[A-Z][A-Z0-9_]*$/.test(p[0]) && p[0].length > 1) return true;
      // Configuration objects and database-generated numeric ids are not request input.
      if (p && p.length >= 2 && /^(config|cfg|conf|settings|options|opts|constants|env)$/i.test(p[p.length - 2])) return true;
      if (p && p.length >= 2 && /^(insertId|lastInsertRowid|lastID|affectedRows|rowCount|count|total)$/.test(p[p.length - 1])) return true;
      // Indexing into a constant: OPERATORS[i], operators[Math.floor(...)] where operators = ["+", "-"]
      const obj = unwrap(n.object);
      if (obj && obj.type === "Identifier") {
        const st = fn.scope.lookup(obj.name);
        if (st && st.safe && st.taints.length === 0) return true;
      }
      return false;
    }
    case "CallExpression":
    case "OptionalCallExpression": {
      const name = calleeName(n);
      const callee = unwrap(n.callee as Node);
      const root = callee && isMember(callee) ? memberPath(callee.object) : null;
      if (name && SAFE_CALLS.has(name)) return true;
      // readFileSync(require.resolve("pkg")): the source of an installed dependency, not input.
      if (name === "readFileSync") {
        const file = unwrap(n.arguments[0] as Node);
        if (file && isCall(file) && memberPath(file.callee as Node)?.join(".") === "require.resolve" && isLiteral(file.arguments[0] as Node)) return true;
      }
      if (root && root[0] === "Math") return true;
      // ids.map(() => "?").join(",")  -> placeholder lists
      if (name === "join" && callee && isMember(callee)) {
        const inner = unwrap(callee.object);
        if (inner && isCall(inner) && calleeName(inner) === "map") {
          const cb = unwrap(inner.arguments[0] as Node);
          if (cb && cb.type === "ArrowFunctionExpression" && cb.body.type !== "BlockStatement") return rec(cb.body);
        }
        return rec(callee.object);
      }
      if (name === "fill" || name === "repeat") return isLiteral(n.arguments[0] as Node);
      if (name === "toString" && callee && isMember(callee)) return rec(callee.object);
      return false;
    }
    case "ArrayExpression":
      return n.elements.every((e) => !!e && e.type !== "SpreadElement" && rec(e));
    default:
      return false;
  }
}

/**
 * Shapes are summaries, so they are bounded: without a cap, `s1 = s0 + s0; s2 = s1 + s1; …`
 * doubles the text and the unsafe list on every line (35 s for a 20-line file), and a long
 * literal makes keyword regexes over the text quadratic.
 */
export const MAX_SHAPE_TEXT = 4096;
export const MAX_SHAPE_UNSAFE = 16;

export function capShape(s: StrShape): StrShape {
  if (s.text.length > MAX_SHAPE_TEXT) s.text = s.text.slice(0, MAX_SHAPE_TEXT);
  if (s.unsafe.length > MAX_SHAPE_UNSAFE) s.unsafe.length = MAX_SHAPE_UNSAFE;
  return s;
}

/** Identifiers that, by convention, hold internally built SQL fragments (column lists, placeholders, clauses). */
const FRAGMENT_NAMES = /^(table|tableName|tbl|schema|schemaName|columns?|cols|fields?|fieldList|columnList|placeholders?|params?Placeholders|where|whereClause|whereSql|conditions?|clauses?|setClause|sets|updates|orderClause|limitClause|joins?|keys|values|valuesSql|selectList|projection|sqlFragment|fragment|filters?Sql)$/i;

/**
 * Describe a string built from pieces. Returns null when the expression is not visibly a built string
 * (e.g. a bare identifier we know nothing about, or a function call).
 */
export function shapeOf(node: Node | null | undefined, fn: FnCtx, fc: FileCtx, depth = 0): StrShape | null {
  const n = unwrap(node);
  if (!n || depth > 30) return null;
  if (n.type === "StringLiteral") return capShape({ text: n.value, unsafe: [], built: false });
  if (n.type === "TemplateLiteral") {
    const shape: StrShape = { text: "", unsafe: [], built: n.expressions.length > 0 };
    n.quasis.forEach((q, i) => {
      if (shape.text.length < MAX_SHAPE_TEXT) shape.text += q.value.cooked ?? q.value.raw;
      const e = n.expressions[i];
      if (e) addPart(shape, e as Node, fn, fc, depth);
    });
    return capShape(shape);
  }
  if (n.type === "BinaryExpression" && n.operator === "+") {
    const shape: StrShape = { text: "", unsafe: [], built: true };
    const parts: Node[] = [];
    const flatten = (x: Node) => {
      const u = unwrap(x);
      if (u && u.type === "BinaryExpression" && u.operator === "+") {
        flatten(u.left as Node);
        flatten(u.right);
      } else if (u) parts.push(u);
    };
    flatten(n);
    let sawString = false;
    for (const p of parts) {
      if (p.type === "StringLiteral" || p.type === "TemplateLiteral") sawString = true;
      if (p.type === "Identifier" && fn.scope.lookup(p.name)?.shape) sawString = true;
      addPart(shape, p, fn, fc, depth);
    }
    return sawString ? capShape(shape) : null;
  }
  if (n.type === "Identifier") {
    const st = fn.scope.lookup(n.name);
    return st?.shape ?? null;
  }
  return null;
}

function addPart(shape: StrShape, e: Node, fn: FnCtx, fc: FileCtx, depth: number): void {
  addPartUncapped(shape, e, fn, fc, depth);
  capShape(shape);
}

function addPartUncapped(shape: StrShape, e: Node, fn: FnCtx, fc: FileCtx, depth: number): void {
  const u = unwrap(e);
  if (!u) return;
  if (u.type === "StringLiteral") {
    shape.text += u.value;
    return;
  }
  if (u.type === "TemplateLiteral" || (u.type === "BinaryExpression" && u.operator === "+")) {
    const inner = shapeOf(u, fn, fc, depth + 1);
    if (inner) {
      shape.text += inner.text;
      shape.unsafe.push(...inner.unsafe);
      return;
    }
  }
  if (u.type === "Identifier") {
    const st = fn.scope.lookup(u.name);
    if (st?.shape) {
      shape.text += st.shape.text;
      shape.unsafe.push(...st.shape.unsafe);
      return;
    }
    if (FRAGMENT_NAMES.test(u.name) && !st?.taints.length) return;
  }
  if (isSafeExpr(u, fn, fc)) return;
  // `${cols.join(", ")}` style fragments built from internal lists.
  if (isCall(u) && calleeName(u) === "join") {
    const callee = unwrap(u.callee as Node);
    const base = callee && isMember(callee) ? unwrap(callee.object) : null;
    if (base && base.type === "Identifier" && FRAGMENT_NAMES.test(base.name) && !fn.scope.lookup(base.name)?.taints.length) return;
  }
  shape.unsafe.push(u);
}

import { isMember, keyName, memberPath, propName, rootIdent, unwrap, type Node } from "../ast";
import type { CodeRule, FileCtx, FnCtx, Taint } from "../model";
import { isSafeExpr, isTypeChecked, shapeOf, taintFor } from "../taint";
import { asCall, calleeModule, confidenceFor, literalValue, moduleIs, objProp, sinkLabel, tracedFlow, type CallNode } from "./common";

/* ------------------------------------------------------------------ SQL */

const SQL_METHODS = new Set([
  "query", "execute", "raw", "$queryRawUnsafe", "$executeRawUnsafe", "whereRaw", "orWhereRaw", "havingRaw",
  "joinRaw", "orderByRaw", "unsafe", "exec", "prepare", "all", "get", "run",
]);
/** Methods whose argument is always SQL, so no keyword check is needed. */
const ALWAYS_SQL = new Set(["$queryRawUnsafe", "$executeRawUnsafe", "whereRaw", "orWhereRaw", "havingRaw", "joinRaw", "orderByRaw"]);
/** Generic method names that need a database-looking receiver as well as SQL-looking text. */
const GENERIC = new Set(["exec", "prepare", "all", "get", "run", "execute", "raw", "unsafe"]);
const DB_RECEIVER = /^(db|database|conn|connection|pool|client|knex|sequelize|prisma|pg|mysql|mysql2|sql|sqlite|sqlite3|tx|trx|transaction|postgres|manager|em|entityManager|dataSource|queryRunner|models|orm|pgClient|dbClient|dbConn|connectionPool)$/i;
const SQL_TEXT = /\b(select\b[\s\S]*\bfrom\b|insert\s+into\b|update\s+[`"\w.]+\s+set\b|delete\s+from\b|drop\s+(table|database)\b|create\s+(table|index|database)\b|alter\s+table\b|truncate\s+table\b|\bwhere\b[\s\S]*(=|like|<|>|\bin\b))/i;

function receiverName(callee: Node): string | null {
  if (!isMember(callee)) return null;
  const obj = unwrap(callee.object);
  if (!obj) return null;
  if (obj.type === "Identifier") return obj.name;
  if (isMember(obj)) return propName(obj);
  if (obj.type === "ThisExpression") return "this";
  return null;
}

/** `db.query({ text: "...", values })` -> the text property; `db.query(q)` where q is such an object. */
function sqlArgument(arg: Node | undefined, fn: FnCtx): Node | null {
  let a = unwrap(arg);
  if (!a) return null;
  if (a.type === "Identifier") {
    const def = unwrap(fn.scope.lookup(a.name)?.def);
    if (def && def.type === "ObjectExpression") a = def;
  }
  if (a.type === "ObjectExpression") {
    const p = objProp(a, "text") ?? objProp(a, "sql") ?? objProp(a, "query");
    return p ? (p.value as Node) : null;
  }
  if (a.type === "TaggedTemplateExpression" || a.type === "ArrowFunctionExpression" || a.type === "FunctionExpression") return null;
  return a;
}

function checkSql(n: Node, fn: FnCtx, fc: FileCtx): void {
  const c = asCall(n);
  if (!c) return;
  const callee = unwrap(c.callee as Node);
  if (!callee || !isMember(callee)) return;
  const method = propName(callee);
  if (!method || !SQL_METHODS.has(method)) return;
  const arg = sqlArgument(c.arguments[0] as Node, fn);
  if (!arg) return;
  const recv = receiverName(callee) ?? "";
  const dbish = DB_RECEIVER.test(recv) || /(db|sql|pool|conn|client|knex|sequelize|repository|repo)$/i.test(recv);
  const shape = shapeOf(arg, fn, fc);
  const sqlish = ALWAYS_SQL.has(method) || (!!shape && SQL_TEXT.test(shape.text));
  // `cmd.exec(...)`, `map.get(...)`, `router.all(...)` etc.: only with a DB receiver and SQL text.
  if (GENERIC.has(method) && !(dbish && sqlish)) return;
  if (method === "query" && !dbish && !sqlish) return;

  const x = taintFor(arg, "sql", fn, fc);
  const label = sinkLabel(c, fc);
  if (x && (sqlish || dbish)) {
    const direct = !shape || !shape.built;
    fc.report({
      ruleId: "inject.sql",
      severity: "high",
      confidence: confidenceFor(x, fn),
      title: direct ? `SQL query taken directly from ${x.label}` : `SQL query built from ${x.label}`,
      node: c,
      evidence: fc.text(c, 120),
      flow: tracedFlow(x, label, c, fc),
    });
    return;
  }
  if (!x && shape && shape.built && shape.unsafe.length && sqlish) {
    fc.report({
      ruleId: "inject.sql",
      severity: "high",
      confidence: "medium",
      title: `SQL query built by inserting ${fc.text(shape.unsafe[0], 40)} into the string`,
      node: c,
      evidence: fc.text(c, 120),
    });
  }
}

/* ---------------------------------------------------------------- NoSQL */

const MONGO_METHODS = new Set([
  "find", "findOne", "findOneAndUpdate", "findOneAndDelete", "findOneAndReplace", "findOneAndRemove", "updateOne",
  "updateMany", "update", "deleteOne", "deleteMany", "remove", "countDocuments", "count", "replaceOne",
]);
/** Option keys that mean "this is a Sequelize / Prisma / TypeORM options object", not a Mongo filter. */
const ORM_KEYS = new Set(["where", "include", "attributes", "select", "order", "orderBy", "limit", "offset", "relations", "take", "skip", "data", "raw"]);

function checkWhereValue(value: Node, at: Node, fn: FnCtx, fc: FileCtx): void {
  const v = unwrap(value);
  if (!v || v.type === "FunctionExpression" || v.type === "ArrowFunctionExpression") return;
  const x = taintFor(v, "nosql", fn, fc);
  if (x) {
    fc.report({
      ruleId: "inject.nosql",
      severity: "high",
      confidence: confidenceFor(x, fn),
      title: `MongoDB $where code built from ${x.label}`,
      node: at,
      evidence: fc.text(at, 120),
      flow: tracedFlow(x, "$where", at, fc),
    });
    return;
  }
  const shape = shapeOf(v, fn, fc);
  if (shape && shape.built && shape.unsafe.length) {
    fc.report({
      ruleId: "inject.nosql",
      severity: "high",
      confidence: "medium",
      title: `MongoDB $where code built by inserting ${fc.text(shape.unsafe[0], 40)}`,
      node: at,
      evidence: fc.text(at, 120),
    });
  }
}

function checkNoSqlProperty(n: Node, fn: FnCtx, fc: FileCtx): void {
  if (n.type !== "ObjectProperty" || keyName(n) !== "$where") return;
  checkWhereValue(n.value as Node, n, fn, fc);
}

function checkNoSqlCall(n: Node, fn: FnCtx, fc: FileCtx): void {
  const c = asCall(n);
  if (!c) return;
  noteValidators(n, fc);
  const callee = unwrap(c.callee as Node);
  if (!callee || !isMember(callee)) return;
  const method = propName(callee);
  if (method === "$where" && c.arguments[0]) {
    checkWhereValue(c.arguments[0] as Node, c, fn, fc);
    return;
  }
  if (!method || !MONGO_METHODS.has(method)) return;
  const root = rootIdent(callee.object);
  if (root === "_" || root === "lodash" || root === "R" || root === "Array") return;
  // Mongo update calls take (filter, update); a single-argument update() is an ORM instance update(values).
  if (/^(update|updateOne|updateMany|findOneAndUpdate|replaceOne|findOneAndReplace)$/.test(method) && c.arguments.length < 2) return;
  const filter = unwrap(c.arguments[0] as Node);
  if (!filter || filter.type === "ArrowFunctionExpression" || filter.type === "FunctionExpression") return;
  const label = sinkLabel(c, fc);

  // Whole request object used as the filter: find(req.body), find({ ...req.query })
  if (filter.type !== "ObjectExpression" || filter.properties.some((p) => p.type === "SpreadElement")) {
    const x = taintFor(filter, "nosql", fn, fc);
    if (x && x.whole && (x.kind === "body" || x.kind === "query" || x.kind === "action" || x.kind === "event")) {
      fc.report({
        ruleId: "inject.nosql",
        severity: "high",
        confidence: confidenceFor(x, fn),
        title: `Database filter taken directly from ${x.label}`,
        node: c,
        evidence: fc.text(c, 120),
        flow: tracedFlow(x, label, c, fc),
      });
      return;
    }
  }
  if (filter.type !== "ObjectExpression") return;
  if (filter.properties.some((p) => p.type !== "SpreadElement" && ORM_KEYS.has(keyName(p) ?? ""))) return;
  // { username: req.body.username }: a JSON body can carry {"$ne": null} instead of a string.
  for (const p of filter.properties) {
    if (p.type !== "ObjectProperty") continue;
    const k = keyName(p);
    if (!k || k.startsWith("$")) continue;
    const v = unwrap(p.value as Node);
    if (!v || !(isMember(v) || v.type === "Identifier")) continue;
    const x = taintFor(v, "nosql", fn, fc);
    if (!x || x.kind !== "body" || x.whole || isTypeChecked(x, fn) || passedValidation(x, fn, fc)) continue;
    // One finding per request field per function: the same id reused in four queries is one bug.
    const key = `nosql-field:${fn.node.start}:${x.label}`;
    if (fc.notes.has(key)) return;
    fc.notes.add(key);
    fc.report({
      ruleId: "inject.nosql",
      severity: "high",
      confidence: "medium",
      title: `Database filter field "${k}" comes straight from ${x.label}`,
      node: c,
      evidence: fc.text(c, 120),
      flow: tracedFlow(x, label, c, fc),
      extra: k,
    });
    return;
  }
}

/* -------------------------------------------------------------- command */

const CP_METHODS = new Set(["exec", "execSync", "spawn", "spawnSync", "execFile", "execFileSync"]);

function shellEnabled(c: CallNode): boolean {
  for (const a of c.arguments) {
    const p = objProp(a as Node, "shell");
    if (p) return literalValue(p.value as Node) !== false;
  }
  return false;
}

function checkCommand(n: Node, fn: FnCtx, fc: FileCtx): void {
  const c = asCall(n);
  if (!c) return;
  const mod = calleeModule(c, fc, fn);
  if (!mod) return;
  let parts: Node[] = [];
  if (moduleIs(mod.source, "child_process") && CP_METHODS.has(mod.method)) {
    if (mod.method === "exec" || mod.method === "execSync") parts = [c.arguments[0] as Node];
    else if (shellEnabled(c)) {
      parts = [c.arguments[0] as Node];
      const args = unwrap(c.arguments[1] as Node);
      if (args && args.type === "ArrayExpression") parts.push(...(args.elements.filter(Boolean) as Node[]));
    } else return;
  } else if (moduleIs(mod.source, "shelljs") && mod.method === "exec") {
    parts = [c.arguments[0] as Node];
  } else return;

  const label = sinkLabel(c, fc);
  for (const p of parts) {
    if (!p) continue;
    const x = taintFor(p, "command", fn, fc);
    if (x) {
      fc.report({
        ruleId: "inject.command",
        severity: "critical",
        confidence: confidenceFor(x, fn),
        title: `Shell command built from ${x.label}`,
        node: c,
        evidence: fc.text(c, 120),
        flow: tracedFlow(x, label, c, fc),
      });
      return;
    }
  }
  const shape = shapeOf(parts[0], fn, fc);
  if (shape && shape.built && shape.unsafe.length && !fc.isTooling) {
    fc.report({
      ruleId: "inject.command",
      severity: "high",
      confidence: "medium",
      title: `Shell command built by inserting ${fc.text(shape.unsafe[0], 40)}`,
      node: c,
      evidence: fc.text(c, 120),
    });
  }
}

/* ----------------------------------------------------------------- code */

const VM_METHODS = new Set(["runInNewContext", "runInThisContext", "runInContext", "compileFunction"]);

function reportCode(c: Node, arg: Node | undefined, what: string, fn: FnCtx, fc: FileCtx, stringOnly: boolean): void {
  const a = unwrap(arg);
  if (!a || isSafeExpr(a, fn, fc)) return;
  if (a.type === "ArrowFunctionExpression" || a.type === "FunctionExpression") return;
  const x = taintFor(a, "code", fn, fc);
  if (x) {
    fc.report({
      ruleId: "inject.code",
      severity: "critical",
      confidence: confidenceFor(x, fn),
      title: `${what} runs ${x.label} as code`,
      node: c,
      evidence: fc.text(c, 120),
      flow: tracedFlow(x, what, c, fc),
    });
    return;
  }
  if (fc.isTooling) return;
  const shape = shapeOf(a, fn, fc);
  if (stringOnly && !(shape && shape.built && shape.unsafe.length)) return;
  if (shape && !shape.unsafe.length) return;
  fc.report({
    ruleId: "inject.code",
    severity: "high",
    confidence: "medium",
    title: `${what} runs a value that is not a fixed string`,
    node: c,
    evidence: fc.text(c, 120),
  });
}

function checkCode(n: Node, fn: FnCtx, fc: FileCtx): void {
  if (n.type === "NewExpression") {
    const callee = unwrap(n.callee as Node);
    const p = memberPath(callee);
    if (p && p.join(".") === "Function") {
      for (const a of n.arguments) reportCode(n, a as Node, "new Function()", fn, fc, false);
      return;
    }
    if (p && p.length === 2 && p[1] === "Script" && (moduleIs(fc.moduleOf(p[0])?.source, "vm") || p[0] === "vm")) {
      reportCode(n, n.arguments[0] as Node, "new vm.Script()", fn, fc, false);
    }
    return;
  }
  const c = asCall(n);
  if (!c) return;
  const callee = unwrap(c.callee as Node);
  if (!callee) return;
  // node-serialize's unserialize() executes functions embedded in the string (CVE-2017-5941).
  const mod = calleeModule(c, fc, fn);
  if (mod && moduleIs(mod.source, "node-serialize") && mod.method === "unserialize") {
    reportCode(c, c.arguments[0] as Node, "unserialize()", fn, fc, false);
    return;
  }
  if (callee.type === "Identifier") {
    if (fn.scope.lookup(callee.name) || fc.moduleOf(callee.name)) {
      // Locally defined eval/setTimeout wrappers are not the global ones, unless imported from vm.
      const imp = fc.moduleOf(callee.name);
      if (imp && moduleIs(imp.source, "vm") && VM_METHODS.has(imp.imported)) reportCode(c, c.arguments[0] as Node, `vm.${imp.imported}()`, fn, fc, false);
      return;
    }
    if (callee.name === "eval") reportCode(c, c.arguments[0] as Node, "eval()", fn, fc, false);
    else if (callee.name === "Function") for (const a of c.arguments) reportCode(c, a as Node, "Function()", fn, fc, false);
    else if (callee.name === "setTimeout" || callee.name === "setInterval")
      reportCode(c, c.arguments[0] as Node, `${callee.name}()`, fn, fc, true);
    return;
  }
  if (isMember(callee)) {
    const p = memberPath(callee);
    if (!p) return;
    const name = p[p.length - 1];
    if (p.length === 2 && (p[0] === "window" || p[0] === "globalThis") && (name === "eval" || name === "setTimeout" || name === "setInterval")) {
      reportCode(c, c.arguments[0] as Node, `${name}()`, fn, fc, name !== "eval");
      return;
    }
    if (VM_METHODS.has(name) && p.length === 2 && (moduleIs(fc.moduleOf(p[0])?.source, "vm") || p[0] === "vm")) {
      reportCode(c, c.arguments[0] as Node, `vm.${name}()`, fn, fc, false);
    }
  }
}

/* -------------------------------------------------------- express-validator */

/** Checks that an object such as {"$ne": null} can't pass. `exists`, `notEmpty` and `isLength` are not among them. */
const FORMAT_CHECKS = new Set([
  "isEmail", "isInt", "isFloat", "isNumeric", "isDecimal", "isBoolean", "isMongoId", "isUUID", "isAlpha",
  "isAlphanumeric", "isDate", "isISO8601", "isMobilePhone", "isSlug", "isHexadecimal",
]);

/** "email" for check("email", "…").isEmail() and similar chains, else null. */
function formatCheckedField(node: Node): string | null {
  let cur = unwrap(node);
  let format = false;
  for (let i = 0; cur && i < 20; i++) {
    if (cur.type !== "CallExpression") return null;
    const callee = unwrap(cur.callee as Node);
    if (callee && isMember(callee)) {
      if (FORMAT_CHECKS.has(propName(callee) ?? "")) format = true;
      cur = unwrap(callee.object);
      continue;
    }
    if (!callee || callee.type !== "Identifier" || !/^(check|body|query|param)$/.test(callee.name)) return null;
    const field = unwrap(cur.arguments[0] as Node);
    return format && field && field.type === "StringLiteral" ? field.value : null;
  }
  return null;
}

/** router.post("/x", [check("email").isEmail()], handler): remember what reaches that handler checked. */
function noteValidators(n: Node, fc: FileCtx): void {
  const c = asCall(n);
  if (!c || c.arguments.length < 2) return;
  const fields = new Set<string>();
  const handlers: Node[] = [];
  for (const a of c.arguments) {
    const u = unwrap(a as Node);
    if (!u) continue;
    if (u.type === "FunctionExpression" || u.type === "ArrowFunctionExpression") handlers.push(u);
    else if (u.type === "CallExpression" && unwrap(u.arguments[0] as Node)?.type.includes("Function")) handlers.push(unwrap(u.arguments[0] as Node)!);
    else
      for (const item of u.type === "ArrayExpression" ? u.elements : [u]) {
        const field = item ? formatCheckedField(item as Node) : null;
        if (field) fields.add(field);
      }
  }
  if (fields.size) for (const h of handlers) fc.validatedFields.set(h, fields);
}

/** The value is a request field that passed a format check, and the handler rejects failed checks. */
function passedValidation(x: Taint, fn: FnCtx, fc: FileCtx): boolean {
  const field = /\.(?:body|query|params)\.(\w+)$/.exec(x.label)?.[1];
  if (!field) return false;
  for (let f: FnCtx | null = fn; f; f = f.parent) {
    if (!fc.validatedFields.get(f.node)?.has(field)) continue;
    return fc.testNodeText(f.node, "validation-result", /validationResult\s*\(/) && fc.testNodeText(f.node, "validation-empty", /\.isEmpty\s*\(\s*\)/);
  }
  return false;
}

export const injectionRules: CodeRule[] = [
  { id: "inject.sql", on: { CallExpression: checkSql, OptionalCallExpression: checkSql } },
  {
    id: "inject.nosql",
    on: { ObjectProperty: checkNoSqlProperty, CallExpression: checkNoSqlCall, OptionalCallExpression: checkNoSqlCall },
  },
  { id: "inject.command", on: { CallExpression: checkCommand, OptionalCallExpression: checkCommand } },
  { id: "inject.code", on: { CallExpression: checkCode, OptionalCallExpression: checkCode, NewExpression: checkCode } },
];


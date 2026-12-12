import type * as t from "@babel/types";
import { identWords, isCall, isFunction, isMember, keyName, memberPath, propName, stringValue, unwrap, type Node } from "../ast";
import type { CodeRule, FileCtx, FnCtx } from "../model";
import { asCall, calleeModule, literalValue, moduleIs, objProp, type CallNode } from "./common";

/** A hardcoded string: a literal, or a const whose value is a literal. Returns the value. */
function hardcodedString(n: Node | null | undefined, fn: FnCtx): string | null {
  const u = unwrap(n);
  if (!u) return null;
  const s = stringValue(u);
  if (s !== null) return s;
  if (u.type === "Identifier") {
    const st = fn.scope.lookup(u.name);
    if (st?.safe && st.def) return stringValue(st.def);
  }
  return null;
}

/** `process.env.SECRET || "fallback"` -> "fallback". */
function literalFallback(n: Node | null | undefined): string | null {
  const u = unwrap(n);
  if (!u || u.type !== "LogicalExpression" || (u.operator !== "||" && u.operator !== "??")) return null;
  return stringValue(u.right);
}

/**
 * `secret: cookieSecret` where cookieSecret was required from a config module, or `config.cookieSecret`:
 * look the key up in the project-wide index of literal secret properties.
 */
function configSecret(n: Node | null | undefined, fn: FnCtx, fc: FileCtx): { file: string; line: number } | null {
  const u = unwrap(n);
  if (!u) return null;
  let key: string | null = null;
  if (u.type === "Identifier") {
    const imp = fc.moduleOf(u.name);
    if (imp && imp.source.startsWith(".")) key = imp.imported === "*" || imp.imported === "default" ? u.name : imp.imported;
  } else if (isMember(u)) {
    const p = memberPath(u);
    if (p && p.length >= 2) {
      const imp = fc.moduleOf(p[0]);
      const configish = /^(config|conf|cfg|settings|env|appConfig|constants)$/i.test(p[0]);
      if ((imp && imp.source.startsWith(".")) || (configish && !fn.scope.lookup(p[0])?.taints.length)) key = p[p.length - 1];
    }
  }
  if (!key) return null;
  return fc.configSecrets.get(key) ?? null;
}

/* -------------------------------------------------------------- auth.jwt */

function jwtMethod(c: CallNode, fc: FileCtx, fn: FnCtx): string | null {
  const mod = calleeModule(c, fc, fn);
  if (mod && moduleIs(mod.source, "jsonwebtoken")) return mod.method;
  const callee = unwrap(c.callee as Node);
  if (callee && isMember(callee)) {
    const p = memberPath(callee);
    if (p && p.length === 2 && /^(jwt|jsonwebtoken)$/i.test(p[0]) && !fn.scope.lookup(p[0]) && !fc.moduleOf(p[0])) return p[1];
  }
  return null;
}

function checkJwt(n: Node, fn: FnCtx, fc: FileCtx): void {
  const c = asCall(n);
  if (!c) return;
  const method = jwtMethod(c, fc, fn);
  if (method !== "sign" && method !== "verify" && method !== "decode") return;
  if (method === "decode") {
    // Decoding (no signature check) inside a request handler of a file that never verifies.
    if (fc.testFileText("verify-call", /\bverify\s*\(/)) return;
    const reads = [...fn.reqNames].some((r) =>
      fc.testNodeText(fn.node, `req-read:${r}`, new RegExp(`(?<![\\w$])${r.replace(/\$/g, "\\$")}\\.(headers|cookies|get|header|query|body)\\b`)),
    );
    if (!reads) return;
    fc.report({
      ruleId: "auth.jwt",
      severity: "high",
      confidence: "medium",
      title: "JWT read with jwt.decode() and never verified",
      node: c,
      evidence: fc.text(c, 120),
      extra: "decode",
    });
    return;
  }
  const secretArg = c.arguments[1] as Node | undefined;
  const lit = hardcodedString(secretArg, fn);
  if (lit !== null && lit.length > 0 && !/PUBLIC KEY/.test(lit)) {
    fc.addSecretLiteral(lit);
    fc.report({
      ruleId: "auth.jwt",
      severity: "high",
      confidence: "high",
      title: method === "sign" ? "JWTs are signed with a secret written in the code" : "JWTs are verified with a secret written in the code",
      node: c,
      evidence: fc.text(c, 120),
      extra: "secret",
    });
  } else if (configSecret(secretArg, fn, fc)) {
    const where = configSecret(secretArg, fn, fc)!;
    fc.report({
      ruleId: "auth.jwt",
      severity: "high",
      confidence: "medium",
      title: `JWT secret is hardcoded in ${where.file}`,
      node: c,
      evidence: `${fc.text(c, 80)} — value defined at ${where.file}:${where.line}`,
      extra: "secret",
    });
  } else {
    const fb = literalFallback(secretArg);
    if (fb !== null && fb.length > 0) {
      fc.addSecretLiteral(fb);
      fc.report({
        ruleId: "auth.jwt",
        severity: "high",
        confidence: "medium",
        title: "JWT secret falls back to a value written in the code",
        node: c,
        evidence: fc.text(c, 120),
        extra: "fallback",
      });
    }
  }
  const opts = c.arguments[2] as Node | undefined;
  if (method === "verify") {
    const algs = objProp(opts, "algorithms");
    const arr = algs ? unwrap(algs.value as Node) : null;
    if (arr && arr.type === "ArrayExpression" && arr.elements.some((e) => (stringValue(e as Node) ?? "").toLowerCase() === "none")) {
      fc.report({
        ruleId: "auth.jwt",
        severity: "high",
        confidence: "high",
        title: 'JWT verification accepts the "none" algorithm (unsigned tokens)',
        node: c,
        evidence: fc.text(c, 120),
        extra: "none",
      });
    }
  } else if (method === "sign") {
    const alg = objProp(opts, "algorithm");
    if (alg && (stringValue(alg.value as Node) ?? "").toLowerCase() === "none") {
      fc.report({
        ruleId: "auth.jwt",
        severity: "high",
        confidence: "high",
        title: 'JWTs are issued with the "none" algorithm (unsigned)',
        node: c,
        evidence: fc.text(c, 120),
        extra: "none",
      });
    }
  }
}

/* ----------------------------------------------------------- config.cors */

function reflectsAnyOrigin(v: Node): boolean {
  const u = unwrap(v);
  if (!u) return false;
  if (u.type === "BooleanLiteral") return u.value;
  if (u.type === "RegExpLiteral") return u.pattern === ".*" || u.pattern === "^.*$";
  if (isFunction(u)) {
    // (origin, cb) => cb(null, true)  — accepts every origin
    const text = (u.body.type === "BlockStatement" ? u.body.body : [u.body]).length;
    if (text !== 1) return false;
    const stmt = u.body.type === "BlockStatement" ? u.body.body[0] : u.body;
    const expr = stmt.type === "ExpressionStatement" ? stmt.expression : stmt.type === "ReturnStatement" ? stmt.argument : stmt;
    const call = unwrap(expr as Node);
    return !!call && isCall(call) && call.arguments.length === 2 && unwrap(call.arguments[1] as Node)?.type === "BooleanLiteral" &&
      (unwrap(call.arguments[1] as Node) as t.BooleanLiteral).value === true;
  }
  return false;
}

function checkCors(n: Node, fn: FnCtx, fc: FileCtx): void {
  const c = asCall(n);
  if (!c) return;
  const callee = unwrap(c.callee as Node);
  if (!callee || callee.type !== "Identifier" || fn.scope.shadows(callee.name)) return;
  const imp = fc.moduleOf(callee.name);
  if (!imp || !moduleIs(imp.source, "cors")) return;
  const opts = unwrap(c.arguments[0] as Node);
  if (!opts) {
    // app.use(cors()); app.options("*", cors()) is one decision: report it once per file.
    if (fc.findings.some((f) => f.ruleId === "config.cors" && f.title.includes("no options"))) return;
    fc.report({
      ruleId: "config.cors",
      severity: "low",
      confidence: "high",
      title: "CORS is open to every website (cors() with no options)",
      node: c,
      evidence: fc.text(c, 120),
    });
    return;
  }
  if (opts.type !== "ObjectExpression") return;
  const origin = objProp(opts, "origin");
  const creds = literalValue(objProp(opts, "credentials")?.value as Node) === true;
  const originVal = origin ? literalValue(origin.value as Node) : "*"; // cors default is "*"
  const star = originVal === "*";
  const reflect = origin ? reflectsAnyOrigin(origin.value as Node) : false;
  if (!star && !reflect) return;
  if (creds && reflect) {
    fc.report({
      ruleId: "config.cors",
      severity: "high",
      confidence: "high",
      title: "CORS reflects any origin and allows credentials",
      node: c,
      evidence: fc.text(c, 120),
    });
  } else if (creds && star) {
    // Browsers refuse `*` together with credentials, so this is broken rather than exploitable;
    // the usual "fix" is to reflect the origin, which is exploitable.
    fc.report({
      ruleId: "config.cors",
      severity: "medium",
      confidence: "high",
      title: 'CORS allows origin "*" together with credentials',
      node: c,
      evidence: fc.text(c, 120),
    });
  } else {
    fc.report({
      ruleId: "config.cors",
      severity: "low",
      confidence: "high",
      title: "CORS is open to every website",
      node: c,
      evidence: fc.text(c, 120),
    });
  }
}

const ACAO = "access-control-allow-origin";
const ACAC = "access-control-allow-credentials";
const ACAC_TRUE = new RegExp(`${ACAC}['"\`]\\s*,\\s*(['"\`]true['"\`]|true)`);

function headerCall(c: CallNode): { name: string; value: Node } | null {
  const callee = unwrap(c.callee as Node);
  if (!callee || !isMember(callee)) return null;
  const m = propName(callee);
  if (m !== "setHeader" && m !== "header" && m !== "set" && m !== "append") return null;
  const name = stringValue(c.arguments[0] as Node);
  if (name === null || !c.arguments[1]) return null;
  return { name: name.toLowerCase(), value: c.arguments[1] as Node };
}

function reflectsRequestOrigin(v: Node, fn: FnCtx, fc: FileCtx): boolean {
  const text = fc.text(v, 120).replace(/\s/g, "");
  return [...fn.reqNames].some((r) =>
    text === `${r}.headers.origin` || text === `${r}.headers["origin"]` || text === `${r}.headers['origin']` ||
    text === `${r}.get("origin")` || text === `${r}.get('origin')` || text === `${r}.header("origin")` || text === `${r}.header('origin')`,
  );
}

function checkCorsHeader(n: Node, fn: FnCtx, fc: FileCtx): void {
  const c = asCall(n);
  if (!c) return;
  const h = headerCall(c);
  if (!h || h.name !== ACAO) return;
  const star = stringValue(h.value) === "*";
  const reflect = !star && reflectsRequestOrigin(h.value, fn, fc);
  if (!star && !reflect) return;
  const creds = fc.testNodeText(fn.node, "acac-true", ACAC_TRUE, true);
  if (reflect && !creds) {
    fc.report({ ruleId: "config.cors", severity: "low", confidence: "medium", title: "CORS header echoes back any requesting origin", node: c, evidence: fc.text(c, 120) });
    return;
  }
  fc.report({
    ruleId: "config.cors",
    severity: reflect ? "high" : creds ? "medium" : "low",
    confidence: "high",
    title: reflect
      ? "CORS header echoes any origin and allows credentials"
      : creds
        ? 'Access-Control-Allow-Origin "*" sent together with credentials'
        : 'Access-Control-Allow-Origin is "*"',
    node: c,
    evidence: fc.text(c, 120),
  });
}

/* ----------------------------------------------- crypto.weak-password-hash */

const PW_WORDS = new Set(["password", "passwd", "pwd", "pass", "passphrase", "pw", "passcode"]);

function mentionsPassword(text: string | null | undefined): boolean {
  if (!text) return false;
  return text
    .split(/[^A-Za-z0-9_$]+/)
    .some((tok) => identWords(tok).some((w) => PW_WORDS.has(w)));
}

/** Names around a hash call: the variable it is assigned to, the object key, the enclosing function. */
function contextNames(fc: FileCtx): string[] {
  const names: string[] = [];
  let sawReturn = false;
  const anc = fc.ancestors;
  for (let i = anc.length - 2; i >= 0 && names.length < 4; i--) {
    const a = anc[i];
    if (a.type === "VariableDeclarator" && a.id.type === "Identifier") names.push(a.id.name);
    else if (a.type === "AssignmentExpression") names.push(fc.text(a.left as Node, 60));
    else if (a.type === "ObjectProperty") names.push(keyName(a) ?? "");
    else if (a.type === "ReturnStatement") {
      sawReturn = true;
      continue;
    }
    if (a.type === "BlockStatement" && sawReturn) continue;
    if (isFunction(a)) {
      const id = (a as t.FunctionDeclaration).id;
      if (id) names.push(id.name);
      else if (a.type === "ClassMethod" || a.type === "ObjectMethod") names.push(keyName(a as t.ObjectMethod) ?? "");
      const parent = anc[i - 1];
      if (parent && parent.type === "VariableDeclarator" && parent.id.type === "Identifier") names.push(parent.id.name);
      // parameter names of the function: hashPassword(password)
      for (const p of a.params) if (p.type === "Identifier") names.push(p.name);
      break;
    }
    if (a.type === "ExpressionStatement" || a.type === "BlockStatement") break;
  }
  return names;
}

function weakAlgorithm(c: CallNode | t.NewExpression, fc: FileCtx): string | null {
  const callee = unwrap(c.callee as Node);
  if (!callee) return null;
  const name = callee.type === "Identifier" ? callee.name : isMember(callee) ? propName(callee) : null;
  if (name === "createHash") {
    const alg = (stringValue(c.arguments[0] as Node) ?? "").toLowerCase().replace("-", "");
    return alg === "md5" || alg === "sha1" ? alg.toUpperCase() : null;
  }
  if (callee.type === "Identifier") {
    const imp = fc.moduleOf(callee.name);
    if (imp && /^(md5|js-md5|blueimp-md5|crypto-js\/md5)$/.test(imp.source)) return "MD5";
    if (imp && /^(sha1|js-sha1|crypto-js\/sha1)$/.test(imp.source)) return "SHA1";
  }
  if (isMember(callee)) {
    const p = memberPath(callee);
    if (p && p.length === 2 && /^cryptojs$/i.test(p[0]) && (p[1] === "MD5" || p[1] === "SHA1")) return p[1];
  }
  return null;
}

function checkWeakHash(n: Node, fn: FnCtx, fc: FileCtx): void {
  void fn;
  const c = asCall(n);
  if (!c) return;
  const alg = weakAlgorithm(c, fc);
  if (!alg) return;
  // Find the hashed value: md5(x) / createHash("md5").update(x)
  let hashed: Node | undefined;
  const callee = unwrap(c.callee as Node);
  const isCreate = (callee?.type === "Identifier" ? callee.name : callee && isMember(callee) ? propName(callee) : null) === "createHash";
  if (!isCreate) hashed = c.arguments[0] as Node;
  else {
    const anc = fc.ancestors;
    for (let i = anc.length - 2; i >= 1; i--) {
      const a = anc[i];
      if (isMember(a) && propName(a) === "update" && isCall(anc[i - 1])) {
        hashed = (anc[i - 1] as CallNode).arguments[0] as Node;
        break;
      }
      if (!isMember(a) && !isCall(a)) break;
    }
  }
  const direct = hashed ? mentionsPassword(fc.text(hashed, 80)) : false;
  const around = contextNames(fc).some((x) => mentionsPassword(x));
  if (!direct && !around) return;
  fc.report({
    ruleId: "crypto.weak-password-hash",
    severity: "medium",
    confidence: direct ? "high" : "medium",
    title: `Password hashed with ${alg}`,
    node: c,
    evidence: fc.text(c, 120),
  });
}

/* ------------------------------------------------- config.insecure-session */

function checkSession(n: Node, fn: FnCtx, fc: FileCtx): void {
  const c = asCall(n);
  if (!c) return;
  const callee = unwrap(c.callee as Node);
  if (!callee) return;
  let mod: string | null = null;
  if (callee.type === "Identifier") {
    const imp = fn.scope.shadows(callee.name) ? undefined : fc.moduleOf(callee.name);
    if (imp && (imp.source === "express-session" || imp.source === "cookie-session")) mod = imp.source;
  } else if (isCall(callee)) {
    const rc = unwrap(callee.callee as Node);
    const src = stringValue(callee.arguments[0] as Node);
    if (rc && rc.type === "Identifier" && rc.name === "require" && (src === "express-session" || src === "cookie-session")) mod = src;
  }
  if (!mod) return;
  const opts = unwrap(c.arguments[0] as Node);
  if (!opts || opts.type !== "ObjectExpression") return;
  const secretProp = objProp(opts, "secret") ?? objProp(opts, "keys");
  if (secretProp) {
    const v = unwrap(secretProp.value as Node);
    let literals = [hardcodedString(v, fn)];
    if (v && v.type === "ArrayExpression" && v.elements.length > 0) literals = v.elements.map((e) => hardcodedString(e as Node, fn));
    const hard = literals.every((l) => l !== null);
    if (hard) {
      for (const l of literals) fc.addSecretLiteral(l as string);
      fc.report({
        ruleId: "config.insecure-session",
        severity: "medium",
        confidence: "high",
        title: "Session cookies are signed with a secret written in the code",
        node: secretProp,
        evidence: fc.text(secretProp, 120),
        extra: "secret",
      });
    } else if (configSecret(v, fn, fc)) {
      const where = configSecret(v, fn, fc)!;
      fc.report({
        ruleId: "config.insecure-session",
        severity: "medium",
        confidence: "medium",
        title: `Session secret is hardcoded in ${where.file}`,
        node: secretProp,
        evidence: `${fc.text(secretProp, 60)} — value defined at ${where.file}:${where.line}`,
        extra: "secret",
      });
    } else if (literalFallback(v) !== null) {
      fc.addSecretLiteral(literalFallback(v) as string);
      fc.report({
        ruleId: "config.insecure-session",
        severity: "medium",
        confidence: "medium",
        title: "Session secret falls back to a value written in the code",
        node: secretProp,
        evidence: fc.text(secretProp, 120),
        extra: "secret",
      });
    }
  }
  const cookie = objProp(opts, "cookie");
  const cookieOpts = mod === "cookie-session" ? opts : cookie ? unwrap(cookie.value as Node) : null;
  for (const flag of ["httpOnly", "secure"] as const) {
    const p = objProp(cookieOpts, flag);
    if (p && literalValue(p.value as Node) === false) {
      fc.report({
        ruleId: "config.insecure-session",
        severity: "low",
        confidence: "high",
        title: flag === "httpOnly" ? "Session cookie readable by page scripts (httpOnly: false)" : "Session cookie also sent over plain HTTP (secure: false)",
        node: p,
        evidence: fc.text(p, 120),
        extra: flag,
      });
    }
  }
}

export const configRules: CodeRule[] = [
  { id: "auth.jwt", on: { CallExpression: checkJwt, OptionalCallExpression: checkJwt } },
  { id: "config.cors", on: { CallExpression: checkCors, OptionalCallExpression: checkCors } },
  { id: "config.cors.header", on: { CallExpression: checkCorsHeader, OptionalCallExpression: checkCorsHeader } },
  { id: "crypto.weak-password-hash", on: { CallExpression: checkWeakHash, OptionalCallExpression: checkWeakHash } },
  { id: "config.insecure-session", on: { CallExpression: checkSession, OptionalCallExpression: checkSession } },
];

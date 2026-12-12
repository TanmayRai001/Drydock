/** auth.jwt, config.insecure-session, config.cors and crypto.weak-password-hash templates. */
import type * as t from "@babel/types";
import { isCall, isMember, keyName, memberPath, propName, stringValue, unwrap } from "../../detectors/code/ast";
import { mentions, src, walk, type Node } from "../ast";
import type { Edit } from "../edit";
import { envExpr, envName, insertAfterNode, insertAtModuleScope, locate, semi, startupCheck } from "./common";
import type { Located } from "../ast";
import { ensureBinding } from "./imports";
import type { Template, TemplateCtx, TemplateResult } from "./types";

const SECRET_FOLLOWUPS = (name: string) => [
  `Set ${name} in your environment (your host's settings, or a .env file that is in .gitignore) to a long random value, e.g. from: openssl rand -base64 32`,
  "Rotate the old secret: it was committed, so treat it as known. Changing it signs everyone out once, which is expected.",
];

/** The top-level `const NAME = "literal"` a secret identifier refers to. */
function literalConst(ctx: TemplateCtx, name: string): { decl: t.VariableDeclarator; stmt: t.VariableDeclaration } | null {
  let hit: { decl: t.VariableDeclarator; stmt: t.VariableDeclaration } | null = null;
  let count = 0;
  walk(ctx.ast, (n) => {
    if (n.type === "VariableDeclaration") {
      for (const d of n.declarations) {
        if (d.id.type === "Identifier" && d.id.name === name) {
          count++;
          if (stringValue(d.init as Node) !== null) hit = { decl: d, stmt: n };
        }
      }
    }
    if (n.type === "AssignmentExpression" && n.left.type === "Identifier" && n.left.name === name) count += 10;
  });
  return count === 1 ? hit : null;
}

/**
 * Replaces a hardcoded secret expression with an environment variable plus a startup check.
 * `value` is the literal, an identifier bound to a literal, or `process.env.X || "fallback"`.
 */
function secretToEnv(ctx: TemplateCtx, loc: Located, value: Node, defaultName: string, what: string): TemplateResult | null {
  const u = unwrap(value);
  if (!u) return null;
  const edits: Edit[] = [];
  let name: string;
  if (stringValue(u) !== null) {
    name = defaultName;
    if (mentions(ctx.content, name)) return null;
    const ins = insertAtModuleScope(ctx, loc, [`const ${name} = ${envExpr(ctx, name)}${semi(ctx.style)}`, startupCheck(ctx, name, name)]);
    if (!ins) return null;
    edits.push(ins, { start: u.start ?? 0, end: u.end ?? 0, text: name });
  } else if (u.type === "Identifier") {
    const c = literalConst(ctx, u.name);
    if (!c || c.stmt.declarations.length !== 1) return null;
    name = /secret|key|token/i.test(u.name) ? envName(u.name) : defaultName;
    edits.push({ start: c.decl.init?.start ?? 0, end: c.decl.init?.end ?? 0, text: envExpr(ctx, name) });
    const check = insertAfterNode(ctx, c.stmt, [startupCheck(ctx, u.name, name)]);
    if (!check) return null;
    edits.push(check);
  } else if (u.type === "LogicalExpression" && (u.operator === "||" || u.operator === "??") && stringValue(u.right as Node) !== null) {
    const p = memberPath(u.left as Node);
    if (!p || p[0] !== "process" || p[1] !== "env" || p.length !== 3) return null;
    name = p[2];
    if (ctx.style.ts) edits.push({ start: u.right.start ?? 0, end: u.right.end ?? 0, text: `${ctx.style.quote}${ctx.style.quote}` });
    else edits.push({ start: u.start ?? 0, end: u.end ?? 0, text: src(ctx.content, u.left as Node) });
    const ins = insertAtModuleScope(ctx, loc, [startupCheck(ctx, `process.env.${name}`, name)]);
    if (!ins) return null;
    edits.push(ins);
  } else return null;
  return {
    edits,
    summary: `Reads the ${what} from the ${name} environment variable instead of the code, and stops the app at startup if it is missing (no fallback value).`,
    followUps: SECRET_FOLLOWUPS(name),
  };
}

/* ---------------------------------------------------------------- auth.jwt */

export const jwtTemplate: Template = (ctx) => {
  const title = ctx.finding.title;
  const loc = locate(ctx, (n) => isCall(n) && ["sign", "verify"].includes((() => {
    const c = unwrap(n.callee as Node);
    return c && isMember(c) ? propName(c) ?? "" : "";
  })()));
  if (!loc) return null;
  const call = loc.node as t.CallExpression;
  if (/secret written in the code|falls back/.test(title)) {
    const secret = call.arguments[1] as Node | undefined;
    if (!secret || secret.type === "SpreadElement") return null;
    return secretToEnv(ctx, loc, secret, "JWT_SECRET", "JWT signing secret");
  }
  if (/"none" algorithm/.test(title)) {
    const opts = unwrap(call.arguments[2] as Node);
    if (!opts || opts.type !== "ObjectExpression") return null;
    const algs = opts.properties.find((p) => p.type === "ObjectProperty" && keyName(p) === "algorithms") as t.ObjectProperty | undefined;
    const arr = algs ? unwrap(algs.value as Node) : null;
    if (!arr || arr.type !== "ArrayExpression") return null;
    const keep = arr.elements.filter((e) => e && (stringValue(e as Node) ?? "").toLowerCase() !== "none") as Node[];
    if (keep.length === 0 || keep.length === arr.elements.length) return null;
    return {
      edits: [{ start: arr.start ?? 0, end: arr.end ?? 0, text: `[${keep.map((e) => src(ctx.content, e)).join(", ")}]` }],
      summary: 'Removes "none" from the accepted algorithms, so unsigned tokens are rejected.',
      followUps: [],
    };
  }
  return null;
};

/* -------------------------------------------------- config.insecure-session */

export const sessionTemplate: Template = (ctx) => {
  const loc = locate(ctx, (n) => n.type === "ObjectProperty" && ["secret", "httpOnly", "secure"].includes(keyName(n) ?? ""));
  if (!loc) return null;
  const prop = loc.node as t.ObjectProperty;
  const key = keyName(prop);
  if (key === "secret") {
    if (/hardcoded in /.test(ctx.finding.title)) return null; // the value lives in another file
    return secretToEnv(ctx, loc, prop.value as Node, "SESSION_SECRET", "session secret");
  }
  const v = unwrap(prop.value as Node);
  if (!v || v.type !== "BooleanLiteral" || v.value !== false) return null;
  if (key === "httpOnly") {
    return {
      edits: [{ start: v.start ?? 0, end: v.end ?? 0, text: "true" }],
      summary: "Turns httpOnly back on, so scripts on the page (including injected ones) can't read the session cookie.",
      followUps: [],
    };
  }
  const q = ctx.style.quote;
  return {
    edits: [{ start: v.start ?? 0, end: v.end ?? 0, text: `process.env.NODE_ENV === ${q}production${q}` }],
    summary: "Marks the session cookie secure in production, so it is only sent over HTTPS there; local development over http keeps working.",
    followUps: ["If the app runs behind a proxy or load balancer (Heroku, Render, Fly…), also call app.set(\"trust proxy\", 1) so Express knows requests arrived over HTTPS."],
  };
};

/* ------------------------------------------------------------- config.cors */

export const corsTemplate: Template = (ctx) => {
  const corsLocal = ensureBinding(ctx, { module: "cors", kind: "default", name: "cors" });
  if (!corsLocal || corsLocal.added) return null;
  const name = corsLocal.expr;
  const loc = locate(ctx, (n) => isCall(n) && unwrap(n.callee as Node)?.type === "Identifier" && (unwrap(n.callee as Node) as t.Identifier).name === name);
  if (!loc) return null;
  const call = loc.node as t.CallExpression;
  const q = ctx.style.quote;
  const listName = mentions(ctx.content, "allowedOrigins") ? null : "allowedOrigins";
  if (!listName) return null;
  const decl = `const ${listName} = (process.env.CORS_ORIGINS ?? ${q}${q}).split(${q},${q}).map((o) => o.trim()).filter(Boolean)${semi(ctx.style)}`;
  const edits: Edit[] = [];
  const opts = unwrap(call.arguments[0] as Node);
  if (!opts) {
    // cors() is usually called twice (app.options and app.use): fix every bare call in the file.
    walk(ctx.ast, (n) => {
      if (isCall(n) && n.arguments.length === 0 && unwrap(n.callee as Node)?.type === "Identifier" && (unwrap(n.callee as Node) as t.Identifier).name === name) {
        edits.push({ start: (n.end ?? 1) - 1, end: (n.end ?? 1) - 1, text: `{ origin: ${listName} }` });
      }
    });
  } else if (opts.type === "ObjectExpression") {
    const origin = opts.properties.find((p) => p.type === "ObjectProperty" && keyName(p) === "origin") as t.ObjectProperty | undefined;
    if (origin) edits.push({ start: origin.value.start ?? 0, end: origin.value.end ?? 0, text: listName });
    else if (opts.properties.length) edits.push({ start: opts.properties[0].start ?? 0, end: opts.properties[0].start ?? 0, text: `origin: ${listName}, ` });
    else edits.push({ start: opts.start ?? 0, end: opts.end ?? 0, text: `{ origin: ${listName} }` });
  } else return null;
  // The trailing `)` of a bare cors() call: make sure we edit inside the parentheses.
  for (const e of edits) if (ctx.content[e.start] !== ")" && e.text.startsWith("{ origin") && e.start === e.end) return null;
  const ins = insertAtModuleScope(ctx, loc, [
    `// Sites allowed to call this API from a browser, e.g. CORS_ORIGINS=https://app.example.com,https://admin.example.com`,
    decl,
  ]);
  if (!ins) return null;
  edits.push(ins);
  return {
    edits,
    summary: "Replaces the allow-everyone CORS setting with an explicit list of allowed sites read from the CORS_ORIGINS environment variable.",
    followUps: ["Set CORS_ORIGINS to your front-end's origin(s), comma-separated. While it is unset, no other website can call this API from a browser (same-origin requests still work)."],
  };
};

/* ---------------------------------------------- crypto.weak-password-hash */

export const weakHashTemplate: Template = (ctx) => {
  const lib = ["bcrypt", "bcryptjs", "argon2"].find((m) => ensureBinding(ctx, { module: m, kind: "default", name: m })?.added === false);
  if (!lib || lib === "argon2") return null; // argon2 is async-only: a sync rewrite would change behaviour
  const b = ensureBinding(ctx, { module: lib, kind: "default", name: lib });
  if (!b) return null;
  const loc = locate(ctx, (n) => isCall(n));
  if (!loc) return null;
  // createHash("md5").update(x).digest(enc) / md5(x): find the outermost call of the chain.
  let outer: Node = loc.node;
  let input: Node | null = null;
  const call = loc.node as t.CallExpression;
  const calleeName = (() => {
    const c = unwrap(call.callee as Node);
    return c?.type === "Identifier" ? c.name : c && isMember(c) ? propName(c) : null;
  })();
  if (calleeName === "createHash") {
    const ps = loc.parents;
    const i = ps.length - 1;
    const m1 = ps[i];
    const c1 = ps[i - 1];
    if (!m1 || !isMember(m1) || propName(m1) !== "update" || !c1 || !isCall(c1)) return null;
    input = c1.arguments[0] as Node;
    outer = c1;
    const m2 = ps[i - 2];
    const c2 = ps[i - 3];
    if (m2 && isMember(m2) && propName(m2) === "digest" && c2 && isCall(c2)) outer = c2;
    else return null;
  } else input = call.arguments[0] as Node;
  if (!input || input.type === "SpreadElement") return null;
  const parentIdx = loc.parents.indexOf(outer);
  const parent = parentIdx >= 0 ? loc.parents[parentIdx - 1] : loc.parents[loc.parents.length - 1];
  if (parent && parent.type === "BinaryExpression" && /^[!=]==?$/.test(parent.operator)) {
    const other = (parent.left === outer ? parent.right : parent.left) as Node;
    const neg = parent.operator.startsWith("!");
    return {
      edits: [{ start: parent.start ?? 0, end: parent.end ?? 0, text: `${neg ? "!" : ""}${b.expr}.compareSync(${src(ctx.content, input)}, ${src(ctx.content, other)})` }],
      summary: `Checks the password with ${lib}.compareSync against the stored bcrypt hash instead of comparing weak ${/sha1/i.test(ctx.finding.title) ? "SHA1" : "MD5"} hashes.`,
      followUps: ["Existing stored hashes are MD5/SHA1 and won't match: re-hash passwords with bcrypt when users next log in (or ask them to reset) before deploying this."],
    };
  }
  return {
    edits: [{ start: outer.start ?? 0, end: outer.end ?? 0, text: `${b.expr}.hashSync(${src(ctx.content, input)}, 12)` }],
    summary: `Hashes the password with ${lib} (cost 12), which is salted and deliberately slow, instead of a fast unsalted hash.`,
    followUps: [
      "Every place that checks a password must now use bcrypt.compare/compareSync instead of re-hashing and comparing.",
      "Existing stored hashes won't match: migrate them (re-hash on next login) or ask users to reset their passwords.",
    ],
  };
};

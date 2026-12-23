/** xss.dangerous-html, xss.reflected, redirect.open and path.traversal templates. */
import type * as t from "@babel/types";
import { isCall, isFunction, isMember, keyName, memberPath, propName, stringValue, unwrap } from "../../detectors/code/ast";
import { enclosingStatement, freshName, mentions, quote, responseName, src, walk, type Node } from "../ast";
import type { Edit } from "../edit";
import { redirectLinks, type RedirectLinks } from "../links";
import { dependencies, insertAtModuleScope, insertBeforeNode, insertBeforeStatement, locate, scopeOf, semi } from "./common";
import { ensureBinding } from "./imports";
import { stringParts } from "./sql";
import type { Template, TemplateCtx } from "./types";

/* ------------------------------------------------------- xss.dangerous-html */

function htmlValue(n: Node): Node | null {
  if (n.type === "JSXAttribute" && n.name.type === "JSXIdentifier" && n.name.name === "dangerouslySetInnerHTML") {
    const v = n.value;
    if (!v || v.type !== "JSXExpressionContainer") return null;
    const obj = unwrap(v.expression as Node);
    if (!obj || obj.type !== "ObjectExpression") return null;
    const p = obj.properties.find((x) => x.type === "ObjectProperty" && keyName(x) === "__html") as t.ObjectProperty | undefined;
    return p ? (p.value as Node) : null;
  }
  if (n.type === "AssignmentExpression" && n.operator === "=" && isMember(n.left as Node)) {
    const prop = propName(n.left as t.MemberExpression);
    return prop === "innerHTML" || prop === "outerHTML" ? (n.right as Node) : null;
  }
  if (isCall(n)) {
    const c = unwrap(n.callee as Node);
    if (!c || !isMember(c)) return null;
    const p = memberPath(c)?.join(".") ?? "";
    const name = propName(c);
    if (p === "document.write" || p === "document.writeln" || p === "window.document.write") return (n.arguments[0] as Node) ?? null;
    if (name === "insertAdjacentHTML") return (n.arguments[1] as Node) ?? null;
    if (name === "bypassSecurityTrustHtml") return (n.arguments[0] as Node) ?? null;
  }
  return null;
}

export const dangerousHtmlTemplate: Template = (ctx) => {
  const loc = locate(ctx, (n) => htmlValue(n) !== null);
  if (!loc) return null;
  const value = htmlValue(loc.node);
  if (!value || value.type === "SpreadElement") return null;
  const deps = dependencies(ctx.files, ctx.file.path);
  const already = ["isomorphic-dompurify", "dompurify"].find((m) => ensureBinding(ctx, { module: m, kind: "default", name: "DOMPurify" })?.added === false);
  // Read the directive from the AST: the old `/^\s*["']use client["']/m` over the whole file was
  // quadratic on a file of blank lines (60,000 newlines: 1.7 s; 512 KB: about 2 minutes).
  const useClient = ctx.ast.program.directives.some((d) => d.value.value === "use client");
  const serverSide = !useClient && (/^(src\/)?(app|pages\/api|server|routes|api)\//.test(ctx.file.path) || /require\(\s*["']express["']\)|from\s+["']express["']/.test(ctx.content));
  // Frameworks that render components on the server (Next.js renders even "use client"
  // components there first). Plain DOMPurify has no sanitize() without a browser window, so
  // those projects need the isomorphic build.
  const ssr = serverSide || ["next", "@remix-run/react", "@remix-run/node", "gatsby", "astro", "nuxt", "@sveltejs/kit"].some((d) => deps.has(d));
  const mod = already ?? (deps.has("isomorphic-dompurify") ? "isomorphic-dompurify" : deps.has("dompurify") && !ssr ? "dompurify" : ssr ? "isomorphic-dompurify" : "dompurify");
  // A plain browser script (no modules) can't import the sanitizer.
  if (!already && !ctx.style.esm && !/\brequire\s*\(/.test(ctx.content)) return null;
  const b = ensureBinding(ctx, { module: mod, kind: "default", name: "DOMPurify" });
  if (!b) return null;
  const edits: Edit[] = [...b.edits, { start: value.start ?? 0, end: value.end ?? 0, text: `${b.expr}.sanitize(${src(ctx.content, value)})` }];
  const installed = deps.has(mod);
  return {
    edits,
    summary: "Cleans the HTML with DOMPurify before it is rendered, so script tags and event-handler attributes are removed while normal formatting stays.",
    followUps: installed ? [] : [`Install the sanitizer: npm install ${mod} (it is not in your package.json yet, so this patch won't run until you add it).`],
  };
};

/* ----------------------------------------------------------- xss.reflected */

function escapeHelper(ctx: TemplateCtx, name: string): string[] {
  const s = semi(ctx.style);
  const i = ctx.style.indent;
  const map = `{ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }`;
  const sig = ctx.style.ts ? `function ${name} (value: unknown): string {` : `function ${name}(value) {`;
  const cast = ctx.style.ts ? ` as Record<string, string>` : "";
  return [
    `/** Escapes text for safe use inside HTML. */`,
    sig,
    `${i}return String(value).replace(/[&<>"']/g, (c) => (${map}${cast})[c])${s}`,
    `}`,
  ];
}

/** True when a top-level import, require, function or variable declares `name`. */
function moduleBinds(ast: t.File, name: string): boolean {
  const declares = (id: Node | null | undefined): boolean => {
    if (!id) return false;
    if (id.type === "Identifier") return id.name === name;
    if (id.type === "ObjectPattern") return id.properties.some((p) => declares((p.type === "RestElement" ? p.argument : p.value) as Node));
    if (id.type === "ArrayPattern") return id.elements.some((e) => declares(e as Node | null));
    if (id.type === "AssignmentPattern") return declares(id.left as Node);
    if (id.type === "RestElement") return declares(id.argument as Node);
    return false;
  };
  for (const stmt of ast.program.body) {
    if (stmt.type === "ImportDeclaration") {
      if (stmt.specifiers.some((s) => s.local.name === name)) return true;
      continue;
    }
    const s = (stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration") && stmt.declaration ? stmt.declaration : stmt;
    if (s.type === "FunctionDeclaration" && s.id?.name === name) return true;
    if (s.type === "VariableDeclaration" && s.declarations.some((d) => declares(d.id as Node))) return true;
  }
  return false;
}

export const reflectedTemplate: Template = (ctx) => {
  const loc = locate(ctx, (n) => {
    if (isCall(n)) {
      const c = unwrap(n.callee as Node);
      return !!c && isMember(c) && ["send", "write", "end"].includes(propName(c) ?? "");
    }
    return n.type === "AssignmentExpression" && memberPath(n.left as Node)?.join(".") === "ctx.body";
  });
  if (!loc) return null;
  const value = (isCall(loc.node) ? loc.node.arguments[0] : (loc.node as t.AssignmentExpression).right) as Node | undefined;
  if (!value || value.type === "SpreadElement") return null;
  const labels = (ctx.finding.flow ?? []).filter((s) => s.kind !== "sink").map((s) => s.label.replace(/[…\s]+$/, "")).filter((l) => l.length > 0);
  if (labels.length === 0) return null;
  const tainted = (e: Node) => {
    const s = src(ctx.content, e);
    return labels.some((l) => (/^[\w$]+$/.test(l) ? mentions(s, l) : s.includes(l)));
  };
  // Reuse an escape helper the file already has.
  // Looked up in the module's top-level declarations, not with a regex over the file: the old
  // `import[^;]*\bescape\b[^;]*from` backtracked cubically (a 22 KB file took 6 s) and also
  // matched names in comments and strings.
  const existing = ["escapeHtml", "escapeHTML", "htmlEscape", "escape"].find((n) => moduleBinds(ctx.ast, n));
  const name = existing ?? freshName(ctx.content, "escapeHtml");
  const edits: Edit[] = [];
  const parts = stringParts(value);
  const targets: Node[] = [];
  if (parts && parts.some((p) => "expr" in p)) {
    for (const p of parts) if ("expr" in p && tainted(p.expr)) targets.push(p.expr);
  } else if (tainted(value)) targets.push(value);
  if (targets.length === 0) return null;
  for (const e of targets) edits.push({ start: e.start ?? 0, end: e.end ?? 0, text: `${name}(${src(ctx.content, e)})` });
  if (!existing) {
    const helper = insertAtModuleScope(ctx, loc, escapeHelper(ctx, name));
    if (!helper) return null;
    edits.push(helper);
  }
  return {
    edits,
    summary: `HTML-escapes the user value${targets.length > 1 ? "s" : ""} before ${targets.length > 1 ? "they go" : "it goes"} into the response, so text like <script> is shown as text instead of running.`,
    followUps: [],
  };
};

/* ----------------------------------------------------------- redirect.open */

function noCalls(n: Node): boolean {
  let ok = true;
  walk(n, (x) => {
    if (isCall(x) || x.type === "NewExpression" || x.type === "AssignmentExpression" || x.type === "UpdateExpression") ok = false;
  });
  return ok;
}

const HTTP_METHODS = new Set(["get", "all", "use"]);
/** More outside addresses than this need a real allow-list, designed by a person. */
const MAX_ALLOWED = 10;

/** The route a handler is registered on, from app.get("/learn", ...); null when it isn't inline. */
function routeOf(parents: Node[]): string | null {
  for (let i = parents.length - 1; i >= 0; i--) {
    const p = parents[i];
    if (!isCall(p)) continue;
    const c = unwrap(p.callee as Node);
    const first = p.arguments[0] as Node | undefined;
    const path = first ? stringValue(first) : null;
    if (c && isMember(c) && HTTP_METHODS.has(propName(c) ?? "") && path && /^\/[\w\-./:]*$/.test(path)) return path;
  }
  return null;
}

/** The query parameter the target comes from: "url" for req.query.url or searchParams.get("url"). */
function queryParam(ctx: TemplateCtx): string | null {
  const label = ctx.finding.flow?.[0]?.label ?? "";
  const m = /\bquery(?:\??\.|\[["'])([\w-]{1,60})/.exec(label) ?? /[sS]earchParams\.get\(["']([\w-]{1,60})["']/.exec(label) ?? /\bsearchParams\??\.(?!get\b)([\w-]{1,60})/.exec(label);
  return m ? m[1] : null;
}

const some = (list: string[]) => list.slice(0, 3).join(", ") + (list.length > 3 ? ` and ${list.length - 3} more` : "");

function redirectFollowUps(links: RedirectLinks | null): string[] {
  const out: string[] = [];
  if (links && links.allowed.length > 0) {
    const n = links.allowed.length;
    out.push(`This app links to ${n === 1 ? "an outside address" : `${n} outside addresses`} through this redirect (${some(links.allowed.map((a) => a.where))}), so the patch still allows ${n === 1 ? "it" : "them"}. Check the list, and add any other address you need.`);
  }
  if (links && links.unclear.length > 0) {
    out.push(`This may break a link: ${some(links.unclear)} may send people to another site through this redirect. If so, add those addresses to an allow-list, or the link will go to "/" instead.`);
  }
  if (out.length === 0) out.push("Links that use this redirect to reach another site will now go to \"/\". If you have any (for example in emails or stored in a database), compare the full address against an allow-list.");
  return out;
}

export const redirectTemplate: Template = (ctx) => {
  // A guard (allow-list) in the handler means external redirects may be intended: leave it to a human.
  if (ctx.finding.confidence !== "high") return null;
  const loc = locate(ctx, (n) => {
    if (!isCall(n)) return false;
    const c = unwrap(n.callee as Node);
    return !!c && ((isMember(c) && propName(c) === "redirect") || (c.type === "Identifier" && c.name === "redirect"));
  });
  if (!loc) return null;
  const call = loc.node as t.CallExpression;
  const callee = unwrap(call.callee as Node);
  const isNext = callee?.type === "Identifier" || /^(NextResponse|Response)\.redirect$/.test(memberPath(callee)?.join(".") ?? "");
  const target = (isNext ? call.arguments[0] : call.arguments[call.arguments.length - 1]) as Node | undefined;
  if (!target || target.type === "SpreadElement" || !noCalls(target)) return null;
  // NextResponse.redirect needs an absolute URL; that is a different fix.
  if (/^(NextResponse|Response)\.redirect$/.test(memberPath(callee)?.join(".") ?? "")) return null;
  const q = ctx.style.quote;
  // A single "/" first, then no space or control character anywhere: browsers drop tabs and
  // newlines from URLs, so "/\t/evil.example" would become "//evil.example" where a framework
  // writes the Location header as is. The value is always a string (a query array would not be).
  const RE = "/^\\/(?![\\/\\\\])[^\\x00-\\x20\\x7f]*$/";
  const param = queryParam(ctx);
  const code = ctx.files.filter((f) => f.kind === "code" && !f.inTestCode);
  const links = param ? redirectLinks(routeOf(loc.parents), param, [...(ctx.markup ?? []), ...code]) : null;
  const urls = links?.allowed.map((a) => a.url) ?? [];
  if (urls.length > MAX_ALLOWED) return null;
  const list = freshName(src(ctx.content, scopeOf(loc)), "allowedRedirects");
  const listLines = urls.length === 0 ? [] : [
    "// Other sites this app links to. Everything else must be a path on this site.",
    ...(urls.length === 1
      ? [`const ${list} = [${quote(urls[0], ctx.style)}]${semi(ctx.style)}`]
      : [`const ${list} = [`, ...urls.map((u) => `${ctx.style.indent}${quote(u, ctx.style)},`), `]${semi(ctx.style)}`]),
  ];
  const edits: Edit[] = [];
  let v: string;
  if (unwrap(target)?.type === "Identifier") {
    v = `String(${src(ctx.content, target)})`;
    if (listLines.length > 0) {
      const ins = insertBeforeStatement(ctx, loc, listLines);
      if (!ins) return null;
      edits.push(ins);
    }
  } else {
    v = freshName(src(ctx.content, scopeOf(loc)), "redirectTarget");
    const ins = insertBeforeStatement(ctx, loc, [
      ...listLines,
      `// ${urls.length > 0 ? "Paths" : "Only same-site paths"} such as "/account" are fine: "//evil.example" and "/\\evil.example" are other sites.`,
      `const ${v} = String(${src(ctx.content, target)})${semi(ctx.style)}`,
    ]);
    if (!ins) return null;
    edits.push(ins);
  }
  edits.push({ start: target.start ?? 0, end: target.end ?? 0, text: `${urls.length > 0 ? `${list}.includes(${v}) || ` : ""}${RE}.test(${v}) ? ${v} : ${q}/${q}` });
  return {
    edits,
    summary: `Only follows the redirect when the target is a path on this site (a single "/" first, no spaces or control characters)${urls.length > 0 ? ` or ${urls.length === 1 ? "the one outside address" : "one of the outside addresses"} this app links to` : ""}; anything else goes to "/" instead.`,
    followUps: redirectFollowUps(links),
  };
};

/* ---------------------------------------------------------- path.traversal */

const FS_CALLS = new Set([
  "readFile", "readFileSync", "createReadStream", "readdir", "readdirSync", "open", "openSync", "writeFile", "writeFileSync",
  "appendFile", "appendFileSync", "createWriteStream", "unlink", "unlinkSync", "rm", "rmSync", "sendFile", "download", "stat", "statSync",
]);

export const pathTemplate: Template = (ctx) => {
  const loc = locate(ctx, (n) => isCall(n) && FS_CALLS.has((() => {
    const c = unwrap(n.callee as Node);
    return c?.type === "Identifier" ? c.name : c && isMember(c) ? propName(c) ?? "" : "";
  })()));
  if (!loc) return null;
  const call = loc.node as t.CallExpression;
  const arg = call.arguments[0] as Node | undefined;
  if (!arg || arg.type === "SpreadElement") return null;
  const argText = src(ctx.content, arg);
  const pathB = ensureBinding(ctx, { module: "path", kind: "default", name: "path" });
  if (!pathB) return null;
  const P = pathB.expr;
  const q = ctx.style.quote;

  // 1) "dir/" + name + ".ext"   2) path.join(base, ..., name)
  let baseExpr: string | null = null;
  let nameExpr: Node | null = null;
  let suffix = "";
  const parts = stringParts(arg);
  if (parts) {
    const exprs = parts.filter((p) => "expr" in p) as { expr: Node }[];
    if (exprs.length !== 1) return null;
    const i = parts.findIndex((p) => "expr" in p);
    const before = parts.slice(0, i).map((p) => (p as { text: string }).text).join("");
    suffix = parts.slice(i + 1).map((p) => (p as { text: string }).text).join("");
    if (!/\/$/.test(before) || /[\/\\]/.test(suffix)) return null;
    baseExpr = `${P}.resolve(${quote(before, ctx.style)})`;
    nameExpr = exprs[0].expr;
  } else {
    const u = unwrap(arg);
    const p = u && isCall(u) ? memberPath(u.callee as Node)?.join(".") : null;
    if (!u || !isCall(u) || (p !== "path.join" && p !== "path.resolve") || u.arguments.length < 2) return null;
    const last = u.arguments[u.arguments.length - 1] as Node;
    const baseArgs = u.arguments.slice(0, -1) as Node[];
    if (!baseArgs.every((a) => stringValue(a) !== null || (a.type === "Identifier" && /^(__dirname|[A-Z][A-Z0-9_]*)$/.test(a.name)) || memberPath(a)?.join(".") === "process.cwd")) return null;
    baseExpr = `${P}.resolve(${baseArgs.map((a) => src(ctx.content, a)).join(", ")})`;
    nameExpr = last;
  }
  if (!nameExpr) return null;
  const scopeText = src(ctx.content, scopeOf(loc));
  const base = freshName(scopeText, "baseDir");
  const file = freshName(scopeText, "filePath");
  const res = responseName(loc.parents);
  const fail = res && mentions(scopeText, res) ? `return ${res}.status(400).send(${q}Invalid file name${q})` : `throw new Error(${q}Invalid file name${q})`;
  const s = semi(ctx.style);
  const nameText = `${P}.basename(String(${src(ctx.content, nameExpr)}))${suffix ? ` + ${quote(suffix, ctx.style)}` : ""}`;
  // Insert before the outermost statement of this function that uses the same path expression
  // (e.g. `if (fs.existsSync(p)) { read(p) }`), so every use reads the checked path.
  const es = enclosingStatement(loc.node, loc.parents);
  if (!es) return null;
  let stmt = es.stmt;
  const uses = (n: Node) => src(ctx.content, n).split(argText).length - 1;
  for (let i = loc.parents.length - 1; i > 0; i--) {
    const p = loc.parents[i];
    if (isFunction(p)) break;
    const container = loc.parents[i - 1];
    if (/Statement$/.test(p.type) && ["BlockStatement", "Program", "SwitchCase"].includes(container.type) && uses(p) > uses(stmt)) stmt = p;
  }
  const ins = insertBeforeNode(ctx, stmt, [
    `const ${base} = ${baseExpr}${s}`,
    `const ${file} = ${P}.resolve(${base}, ${nameText})${s}`,
    `if (!${file}.startsWith(${base} + ${P}.sep)) ${fail}${s}`,
  ]);
  if (!ins) return null;
  const edits: Edit[] = [...pathB.edits, ins];
  walk(stmt, (n) => {
    if (n !== arg && n.type === arg.type && n.start !== arg.start && src(ctx.content, n) === argText) {
      edits.push({ start: n.start ?? 0, end: n.end ?? 0, text: file });
      return false;
    }
  });
  edits.push({ start: arg.start ?? 0, end: arg.end ?? 0, text: file });
  return {
    edits,
    summary: `Keeps only the file name part of the user value (path.basename), builds the full path inside the intended folder and refuses the request if the result still points outside it. Names with sub-folders are now refused.`,
    followUps: [],
  };
};

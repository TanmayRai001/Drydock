import { calleeName, isMember, memberPath, propName, rootIdent, unwrap, type Node } from "../ast";
import type { CodeRule, FileCtx, FnCtx } from "../model";
import { isSafeExpr, taintFor } from "../taint";
import {
  asCall, calleeModule, confidenceFor, hostIsFixed, leadingLiteral, moduleIs, objProp, resRoot, sinkLabel, tracedFlow,
} from "./common";

/* ----------------------------------------------------- xss.dangerous-html */

function reportHtml(at: Node, value: Node, what: string, fn: FnCtx, fc: FileCtx): void {
  const v = unwrap(value);
  if (!v || isSafeExpr(v, fn, fc)) return;
  // URL-encoding removes < > " so the value cannot open a tag.
  if (v.type === "CallExpression" && /^encodeURI(Component)?$/.test(calleeName(v) ?? "")) return;
  const x = taintFor(v, "xss", fn, fc);
  if (x) {
    fc.report({
      ruleId: "xss.dangerous-html",
      severity: "high",
      confidence: confidenceFor(x, fn),
      title: `${what} receives ${x.label}`,
      node: at,
      evidence: fc.text(at, 120),
      flow: tracedFlow(x, what, at, fc),
    });
    return;
  }
  // Still shown, but low: these two usually hold markup that is already escaped.
  const usually = isMember(v) && propName(v) === "outerHTML"
    ? "copies an element's own markup"
    : isHighlighterState(v, fc)
      ? "holds syntax-highlighter output"
      : null;
  fc.report({
    ruleId: "xss.dangerous-html",
    severity: usually ? "low" : "medium",
    confidence: "medium",
    title: usually ? `${what} renders ${fc.text(v, 40)}, which ${usually}; check nothing else feeds it` : `${what} renders ${fc.text(v, 40)} without sanitising it`,
    node: at,
    evidence: fc.text(at, 120),
  });
}

/** `const [html, setHtml] = useState()` in a file that imports a highlighter, which escapes its input. */
function isHighlighterState(v: Node, fc: FileCtx): boolean {
  const name = rootIdent(v);
  if (!name || !/^\w+$/.test(name)) return false;
  const text = fc.file.content;
  return (
    /(?:\bfrom\s+|\bimport\(\s*)["'](?:shiki|prismjs|highlight\.js)\b/.test(text) &&
    new RegExp(`\\[\\s*${name}\\s*,\\s*set\\w+\\s*\\]\\s*=\\s*(?:React\\.)?useState\\b`).test(text)
  );
}

function checkJsxAttr(n: Node, fn: FnCtx, fc: FileCtx): void {
  if (n.type !== "JSXOpeningElement") return;
  const el = n.name.type === "JSXIdentifier" ? n.name.name : null;
  for (const attr of n.attributes) {
    if (attr.type !== "JSXAttribute" || attr.name.type !== "JSXIdentifier" || attr.name.name !== "dangerouslySetInnerHTML") continue;
    if (!attr.value || attr.value.type !== "JSXExpressionContainer") continue;
    const expr = unwrap(attr.value.expression as Node);
    if (!expr) continue;
    let obj: Node | null = expr;
    if (obj.type === "Identifier") obj = unwrap(fn.scope.lookup(obj.name)?.def) ?? null;
    const html = objProp(obj, "__html");
    if (!html) continue;
    const v = unwrap(html.value as Node);
    if (!v) continue;
    // JSON-LD / inline config: <script dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }} />
    if (el === "script" && v.type === "CallExpression" && memberPath(v.callee)?.join(".") === "JSON.stringify") continue;
    reportHtml(attr, v, "dangerouslySetInnerHTML", fn, fc);
  }
}

function checkHtmlAssign(n: Node, fn: FnCtx, fc: FileCtx): void {
  if (n.type !== "AssignmentExpression") return;
  const left = unwrap(n.left as Node);
  if (!left || !isMember(left)) return;
  const prop = propName(left);
  if (prop === "innerHTML" || prop === "outerHTML") {
    if (n.operator !== "=" && n.operator !== "+=") return;
    reportHtml(n, n.right, prop, fn, fc);
    return;
  }
  // Koa: ctx.body = `<h1>${ctx.query.name}</h1>`
  const p = memberPath(left);
  if (p && p.length === 2 && p[0] === "ctx" && p[1] === "body") reflected(n, n.right, "ctx.body", fn, fc);
}

function checkHtmlCall(n: Node, fn: FnCtx, fc: FileCtx): void {
  const c = asCall(n);
  if (!c) return;
  const callee = unwrap(c.callee as Node);
  if (!callee || !isMember(callee)) return;
  const p = memberPath(callee);
  const name = propName(callee);
  if (p && (p.join(".") === "document.write" || p.join(".") === "document.writeln" || p.join(".") === "window.document.write")) {
    reportHtml(c, c.arguments[0] as Node, `${name}()`, fn, fc);
    return;
  }
  if (name === "insertAdjacentHTML" && c.arguments[1]) {
    reportHtml(c, c.arguments[1] as Node, "insertAdjacentHTML()", fn, fc);
    return;
  }
  if (name === "bypassSecurityTrustHtml" && c.arguments[0]) {
    reportHtml(c, c.arguments[0] as Node, "bypassSecurityTrustHtml()", fn, fc);
  }
}

/* --------------------------------------------------------- xss.reflected */

const JSONISH_TYPE = /content-type['"`]?\s*[,:]\s*['"`](application\/json|text\/plain|text\/csv|image\/)|\.type\(\s*['"`](json|text|txt|application\/json|text\/plain)|\.json\(/i;

const NON_HTML_TYPE = /content-type['"`]?\s*[,:]\s*['"`](application\/json|text\/plain)|\.type\(\s*['"`](json|text|txt|application\/json|text\/plain)/i;

function reflected(at: Node, value: Node | undefined, what: string, fn: FnCtx, fc: FileCtx): void {
  const v = unwrap(value);
  if (!v) return;
  // An object or array literal is serialised as JSON by Express, Fastify and Koa, whatever
  // strings it holds (fastify/fastify integration/server.js: `reply.send({ data: \`${id}\` })`).
  if (v.type === "ObjectExpression" || v.type === "ArrayExpression") return;
  const x = taintFor(v, "xss", fn, fc);
  if (!x) return;
  const built = v.type === "TemplateLiteral" || (v.type === "BinaryExpression" && v.operator === "+");
  if (!built && x.whole) return; // objects are sent as JSON
  // Explicit non-HTML content type in the handler.
  if (fc.testNodeText(fn.node, "non-html-type", NON_HTML_TYPE)) return;
  fc.report({
    ruleId: "xss.reflected",
    severity: "high",
    confidence: confidenceFor(x, fn),
    title: `${x.label} is echoed back into the HTML response`,
    node: at,
    evidence: fc.text(at, 120),
    flow: tracedFlow(x, what, at, fc),
  });
}

function checkReflected(n: Node, fn: FnCtx, fc: FileCtx): void {
  const c = asCall(n);
  if (!c) return;
  const callee = unwrap(c.callee as Node);
  if (!callee || !isMember(callee)) return;
  const m = propName(callee);
  if (m !== "send" && m !== "write" && m !== "end") return;
  if (!resRoot(c, fn)) return;
  // res.status(200).json(...).send() chains that already chose JSON
  if (JSONISH_TYPE.test(fc.text(callee, 200)) && /\.json\(/.test(fc.text(callee, 200))) return;
  reflected(c, c.arguments[0] as Node, sinkLabel(c, fc), fn, fc);
}

/* --------------------------------------------------------- redirect.open */

function checkRedirect(n: Node, fn: FnCtx, fc: FileCtx): void {
  const c = asCall(n);
  if (!c) return;
  const callee = unwrap(c.callee as Node);
  if (!callee) return;
  let target: Node | undefined;
  if (isMember(callee)) {
    const m = propName(callee);
    if (m !== "redirect") return;
    const p = memberPath(callee);
    const root = rootIdent(callee.object);
    if (p && (p.join(".") === "NextResponse.redirect" || p.join(".") === "Response.redirect")) target = c.arguments[0] as Node;
    else if (root && (fn.resNames.has(root) || root === "ctx" || root === "reply" || root === "h")) target = c.arguments[c.arguments.length - 1] as Node;
    else return;
  } else if (callee.type === "Identifier") {
    if (callee.name !== "redirect" && callee.name !== "permanentRedirect") return;
    const mod = calleeModule(c, fc, fn);
    if (!mod || !moduleIs(mod.source, "next/navigation")) return;
    target = c.arguments[0] as Node;
  } else return;
  if (!target) return;
  const x = taintFor(target, "redirect", fn, fc);
  if (!x) return;
  if (hostIsFixed(leadingLiteral(target, fn))) return;
  fc.report({
    ruleId: "redirect.open",
    severity: "medium",
    confidence: confidenceFor(x, fn),
    title: `Redirect target taken from ${x.label}`,
    node: c,
    evidence: fc.text(c, 120),
    flow: tracedFlow(x, sinkLabel(c, fc), c, fc),
  });
}

/* -------------------------------------------------------- path.traversal */

const FS_READ = new Set([
  "readFile", "readFileSync", "createReadStream", "readdir", "readdirSync", "open", "openSync",
]);
const FS_WRITE = new Set([
  "writeFile", "writeFileSync", "appendFile", "appendFileSync", "createWriteStream", "unlink", "unlinkSync", "rm", "rmSync",
]);
const FS_MODULES = ["fs", "fs/promises", "fs-extra", "graceful-fs"];

function checkPath(n: Node, fn: FnCtx, fc: FileCtx): void {
  const c = asCall(n);
  if (!c) return;
  const callee = unwrap(c.callee as Node);
  if (!callee) return;
  let what: string | null = null;
  let arg: Node | undefined = c.arguments[0] as Node;
  const name = calleeName(c);
  if (!name) return;
  if (FS_READ.has(name) || FS_WRITE.has(name)) {
    const mod = calleeModule(c, fc, fn);
    let isFs = !!mod && moduleIs(mod.source, ...FS_MODULES);
    if (!isFs && isMember(callee)) {
      const p = memberPath(callee);
      // fs.promises.readFile, fsp.readFile without a visible import (e.g. passed in)
      if (p && (p[0] === "fs" || p[0] === "fsp" || p[0] === "fse") && !fn.scope.lookup(p[0])) isFs = true;
      if (p && p.length === 3 && p[1] === "promises" && moduleIs(fc.moduleOf(p[0])?.source, ...FS_MODULES)) isFs = true;
    }
    if (!isFs) return;
    what = `${fc.text(callee, 40)}()`;
  } else if ((name === "sendFile" || name === "download") && isMember(callee) && resRoot(c, fn)) {
    // With a `root` option both resolve the path under root and refuse ".." (send's up-path
    // check); res.download has taken the same option since Express 4.16.
    if (c.arguments.slice(1).some((a) => !!objProp(a as Node, "root"))) return;
    what = `res.${name}()`;
  } else return;
  if (!arg) return;
  arg = unwrap(arg) ?? undefined;
  const x = taintFor(arg, "path", fn, fc);
  if (!x) return;
  if (fn.pathGuard) return;
  const write = FS_WRITE.has(name);
  fc.report({
    ruleId: "path.traversal",
    severity: "high",
    confidence: confidenceFor(x, fn),
    title: write ? `File written to a path built from ${x.label}` : `File path built from ${x.label}`,
    node: c,
    evidence: fc.text(c, 120),
    flow: tracedFlow(x, what, c, fc),
  });
}

export const webRules: CodeRule[] = [
  {
    id: "xss.dangerous-html",
    on: {
      JSXOpeningElement: checkJsxAttr,
      AssignmentExpression: checkHtmlAssign,
      CallExpression: checkHtmlCall,
      OptionalCallExpression: checkHtmlCall,
    },
  },
  { id: "xss.reflected", on: { CallExpression: checkReflected, OptionalCallExpression: checkReflected } },
  { id: "redirect.open", on: { CallExpression: checkRedirect, OptionalCallExpression: checkRedirect } },
  { id: "path.traversal", on: { CallExpression: checkPath, OptionalCallExpression: checkPath } },
];

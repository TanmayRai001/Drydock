import * as t from "@babel/types";
import type { FlowStep } from "../../types";
import { calleeName, isCall, isFunction, isMember, keyName, memberPath, propName, stringValue, unwrap, type Node } from "./ast";
import { FileCtx, Scope, type Checker, type CodeRule, type FnCtx, type Taint, type VarState } from "./model";
import { capShape, isSafeExpr, shapeOf, taintOf } from "./taint";

const ROUTE_METHODS = new Set(["get", "post", "put", "patch", "delete", "del", "all", "use", "options", "head", "route"]);
const HTTP_EXPORTS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const GUARD_CALL = /^(is[A-Z0-9]\w*|validate\w*|check\w*|assert\w*|test|match|includes|has|matches|safeParse|parse)$/;
const PATH_GUARD = /\bbasename\s*\(|\.startsWith\s*\(|\.includes\s*\(\s*['"`](\.\.|\/|\\\\)['"`]|indexOf\s*\(\s*['"`](\.\.|\/)['"`]|\brelative\s*\(|\bisInside|\bisPathInside|\bcontains\s*\(\s*['"`]\.\./;

/** Node types that hold only type information; skipping them keeps the walk fast. */
function isTypeOnly(type: string): boolean {
  if (!type.startsWith("TS")) return type === "TypeAnnotation" || type === "InterfaceDeclaration" || type === "TypeAlias";
  return !(
    type === "TSAsExpression" ||
    type === "TSSatisfiesExpression" ||
    type === "TSNonNullExpression" ||
    type === "TSTypeAssertion" ||
    type === "TSParameterProperty" ||
    type === "TSExportAssignment" ||
    type === "TSModuleDeclaration" ||
    type === "TSModuleBlock"
  );
}

const SKIP_KEYS = new Set(["typeAnnotation", "returnType", "typeParameters", "typeArguments", "superTypeArguments", "implements", "decorators"]);

export class Analyzer {
  private readonly checkers = new Map<string, Checker[]>();
  private routeHandlers = new WeakSet<Node>();

  constructor(rules: CodeRule[]) {
    for (const r of rules) {
      for (const [type, fn] of Object.entries(r.on)) {
        if (!fn) continue;
        const list = this.checkers.get(type) ?? [];
        list.push(fn);
        this.checkers.set(type, list);
      }
    }
  }

  run(ast: t.File, fc: FileCtx): void {
    this.routeHandlers = new WeakSet();
    collectImports(ast, fc);
    fc.useServerFile = ast.program.directives.some((d) => d.value.value === "use server");
    const scope = new Scope(null);
    const top: FnCtx = {
      node: ast.program,
      parent: null,
      scope,
      reqNames: new Set(["req", "request"].filter((n) => !fc.imports.has(n))),
      resNames: new Set(["res", "response"].filter((n) => !fc.imports.has(n))),
      propsNames: new Set(),
      eventNames: new Set(),
      guards: new Set(),
      typeChecked: new Set(),
      pathGuard: false,
    };
    // Hoist top-level constants with literal values so functions declared earlier can see them.
    for (const stmt of ast.program.body) {
      const decl = stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
      if (decl && decl.type === "VariableDeclaration") {
        for (const d of decl.declarations) {
          if (d.id.type === "Identifier" && d.init && isSafeExpr(d.init, top, fc)) {
            scope.declare(d.id.name, { taints: [], safe: true, shape: shapeOf(d.init, top, fc) ?? undefined, def: d.init });
          }
        }
      }
    }
    this.visit(ast.program, top, fc);
  }

  private check(n: Node, fn: FnCtx, fc: FileCtx): void {
    const list = this.checkers.get(n.type);
    if (!list) return;
    for (const c of list) {
      try {
        c(n, fn, fc);
      } catch {
        // A rule bug must never stop the scan of the rest of the file.
      }
    }
  }

  private visitChildren(n: Node, fn: FnCtx, fc: FileCtx): void {
    const keys = t.VISITOR_KEYS[n.type] ?? [];
    for (const k of keys) {
      if (SKIP_KEYS.has(k)) continue;
      const v = (n as unknown as Record<string, unknown>)[k];
      if (Array.isArray(v)) {
        for (const c of v) if (c && typeof c === "object" && "type" in c) this.visit(c as Node, fn, fc);
      } else if (v && typeof v === "object" && "type" in v) {
        this.visit(v as Node, fn, fc);
      }
    }
  }

  private visit(n: Node | null | undefined, fn: FnCtx, fc: FileCtx): void {
    if (!n || isTypeOnly(n.type)) return;
    fc.ancestors.push(n);
    try {
      this.visitNode(n, fn, fc);
    } finally {
      fc.ancestors.pop();
    }
  }

  private visitNode(n: Node, fn: FnCtx, fc: FileCtx): void {
    if (isFunction(n)) {
      this.check(n, fn, fc);
      this.enterFunction(n, fn, fc);
      return;
    }
    switch (n.type) {
      case "VariableDeclarator": {
        this.visit(n.init, fn, fc);
        if (n.init) bindPattern(n.id, n.init, fn, fc, true);
        else declareNames(n.id, fn);
        this.check(n, fn, fc);
        return;
      }
      case "AssignmentExpression": {
        this.check(n, fn, fc);
        this.visit(n.right, fn, fc);
        if (n.left.type !== "Identifier" && !isPattern(n.left)) this.visit(n.left, fn, fc);
        bindAssignment(n, fn, fc);
        return;
      }
      case "ForOfStatement":
      case "ForInStatement": {
        this.visit(n.right, fn, fc);
        const left = n.left.type === "VariableDeclaration" ? n.left.declarations[0]?.id : n.left;
        if (left) {
          if (n.type === "ForOfStatement") bindPattern(left as Node, n.right, fn, fc, true, "element");
          else declareNames(left as Node, fn);
        }
        this.visit(n.body, fn, fc);
        return;
      }
      case "CatchClause": {
        if (n.param) declareNames(n.param, fn);
        this.visit(n.body, fn, fc);
        return;
      }
      case "BinaryExpression": {
        // typeof req.body.id !== "string"
        for (const side of [n.left, n.right]) {
          const u = unwrap(side as Node);
          if (u && u.type === "UnaryExpression" && u.operator === "typeof") {
            const arg = unwrap(u.argument);
            if (arg) fn.typeChecked.add(fc.text(arg, 60));
            if (arg && arg.type === "Identifier") fn.guards.add(arg.name);
          }
        }
        break;
      }
      case "CallExpression":
      case "OptionalCallExpression": {
        this.markRouteHandlers(n);
        noteGuards(n, fn, fc);
        break;
      }
      default:
        break;
    }
    this.check(n, fn, fc);
    this.visitChildren(n, fn, fc);
  }

  /** `app.get("/x", auth, (req, res) => ...)`: remember handler functions so their params are request/response. */
  private markRouteHandlers(n: t.CallExpression | t.OptionalCallExpression): void {
    const callee = unwrap(n.callee as Node);
    if (!callee || !isMember(callee)) return;
    const m = propName(callee);
    if (!m || !ROUTE_METHODS.has(m)) return;
    for (const a of n.arguments) {
      const u = unwrap(a as Node);
      if (u && isFunction(u) && u.params.length >= 2) this.routeHandlers.add(u);
    }
  }

  private enterFunction(n: t.Function, parent: FnCtx, fc: FileCtx): void {
    const scope = new Scope(parent.scope);
    const fn: FnCtx = {
      node: n,
      parent,
      scope,
      reqNames: new Set(parent.reqNames),
      resNames: new Set(parent.resNames),
      propsNames: new Set(parent.propsNames),
      eventNames: new Set(parent.eventNames),
      guards: new Set(),
      typeChecked: new Set(),
      pathGuard: parent.pathGuard || PATH_GUARD.test(fc.file.content.slice(n.start ?? 0, n.end ?? 0)),
    };
    // Function name binding (so recursion / later calls do not look tainted).
    if ((n.type === "FunctionDeclaration" || n.type === "FunctionExpression") && n.id) {
      parent.scope.declare(n.id.name, { taints: [], safe: false });
    }
    const params = n.params.map((p) => (p.type === "TSParameterProperty" ? p.parameter : p)) as Node[];
    for (const p of params) declareNames(p, fn);
    const first = params[0];
    const second = params[1];
    const firstName = first && first.type === "Identifier" ? first.name : null;
    const secondName = second && second.type === "Identifier" ? second.name : null;

    // A param named req/res in a nested function that is not a handler still refers to the request by convention;
    // but a param that shadows a request name with something else (e.g. `request` as a library) is rare. Keep it.
    if (this.routeHandlers.has(n) && params.length >= 2) {
      if (firstName) fn.reqNames.add(firstName);
      if (secondName) fn.resNames.add(secondName);
    }
    if (firstName === "event" || firstName === "evt") fn.eventNames.add(firstName);
    // Typed handlers: (req: Request, res: Response) or ({ query, body }: Request, res: Response)
    if (first && typeName(first) && REQUEST_TYPES.has(typeName(first)!)) {
      if (firstName) fn.reqNames.add(firstName);
      if (secondName && second && /^(Response|ExpressResponse|NextApiResponse|FastifyReply)$/.test(typeName(second) ?? "")) fn.resNames.add(secondName);
    }
    if (first && first.type === "ObjectPattern" && (REQUEST_TYPES.has(typeName(first) ?? "") || this.routeHandlers.has(n) ||
      (secondName !== null && fn.resNames.has(secondName)))) {
      bindRequestPattern(first, fn, fc);
      if (secondName) fn.resNames.add(secondName);
    }

    const exportName = exportedName(n);
    if (fc.nextKind === "route" && exportName && HTTP_EXPORTS.has(exportName)) {
      if (firstName) fn.reqNames.add(firstName);
      if (secondName) fn.propsNames.add(secondName);
    }
    if (fc.nextKind === "page" && firstName && (exportName === "default" || exportName === "generateMetadata")) {
      fn.propsNames.add(firstName);
    }
    if (fc.nextKind || exportName === "getServerSideProps") {
      for (const p of params.slice(0, 2)) {
        if (p.type === "ObjectPattern") bindNextProps(p, fn, fc, exportName === "getServerSideProps");
      }
      if (exportName === "getServerSideProps" && firstName) fn.propsNames.add(firstName);
    }
    // Server actions: every argument of an exported function in a "use server" module (or a function with
    // its own "use server" directive) is sent by the browser and can be anything.
    const fnUseServer = n.body.type === "BlockStatement" && n.body.directives.some((d) => d.value.value === "use server");
    if (fnUseServer || (fc.useServerFile && exportName)) {
      for (const p of params) {
        if (p.type === "Identifier") {
          const x: Taint = {
            kind: "action",
            label: p.name,
            steps: [fc.step("source", `${p.name} (server action argument)`, p)],
            whole: true,
            vars: [p.name],
            cleared: [],
            fresh: false,
          };
          fn.scope.declare(p.name, { taints: [x], safe: false });
        }
      }
    }
    // Default values: `function f(id = req.query.id)` is rare; ignore.
    for (const p of params) {
      if (p.type === "AssignmentPattern") this.visit(p.right, fn, fc);
    }
    if (n.body.type === "BlockStatement") this.visit(n.body, fn, fc);
    else this.visit(n.body, fn, fc);
  }
}

const REQUEST_TYPES = new Set(["Request", "ExpressRequest", "NextRequest", "NextApiRequest", "FastifyRequest"]);

/** Name of a parameter's TS type reference: `req: Request` -> "Request". */
function typeName(p: Node): string | null {
  const ann = (p as Node & { typeAnnotation?: Node | null }).typeAnnotation;
  if (!ann || ann.type !== "TSTypeAnnotation") return null;
  const ref = ann.typeAnnotation;
  if (ref.type !== "TSTypeReference") return null;
  const tn = ref.typeName;
  if (tn.type === "Identifier") return tn.name;
  if (tn.type === "TSQualifiedName") return tn.right.name;
  return null;
}

/** `({ query, body: { id } }, res) => ...`: destructured request fields are sources. */
function bindRequestPattern(p: t.ObjectPattern, fn: FnCtx, fc: FileCtx): void {
  const KINDS: Record<string, Taint["kind"]> = { query: "query", body: "body", params: "params", headers: "headers", cookies: "cookies" };
  for (const prop of p.properties) {
    if (prop.type !== "ObjectProperty") continue;
    const key = keyName(prop);
    if (!key || !KINDS[key]) continue;
    const x: Taint = {
      kind: KINDS[key],
      label: `req.${key}`,
      steps: [fc.step("source", `req.${key}`, prop)],
      whole: true,
      vars: [`req.${key}`],
      cleared: [],
      fresh: true,
    };
    const value = prop.value.type === "AssignmentPattern" ? prop.value.left : prop.value;
    bindTaintsToPattern(value as Node, [x], fn, fc, prop, true);
  }
}

function isPattern(n: Node): boolean {
  return n.type === "ObjectPattern" || n.type === "ArrayPattern";
}

/** `export function GET`, `export const GET = ...`, `export default function`. */
function exportedName(n: t.Function): string | null {
  const anyN = n as Node & { _exportName?: string | null };
  return anyN._exportName ?? null;
}

/** Bind `{ params, searchParams }` (and nested patterns) from Next.js page/route props. */
function bindNextProps(p: t.ObjectPattern, fn: FnCtx, fc: FileCtx, gssp: boolean): void {
  for (const prop of p.properties) {
    if (prop.type !== "ObjectProperty") continue;
    const key = keyName(prop);
    const accepted = gssp ? key === "query" || key === "params" : key === "params" || key === "searchParams";
    if (!key || !accepted) continue;
    const label = key;
    const x: Taint = {
      kind: key === "params" ? "params" : "query",
      label,
      steps: [fc.step("source", `${label} (from the URL)`, prop)],
      whole: true,
      vars: [label],
      cleared: [],
      fresh: true,
    };
    const value = prop.value.type === "AssignmentPattern" ? prop.value.left : prop.value;
    bindTaintsToPattern(value as Node, [x], fn, fc, prop, true);
  }
}

function declareNames(p: Node, fn: FnCtx): void {
  const u = p;
  switch (u.type) {
    case "Identifier":
      fn.scope.declare(u.name, { taints: [], safe: false });
      return;
    case "AssignmentPattern":
      declareNames(u.left, fn);
      return;
    case "RestElement":
      declareNames(u.argument, fn);
      return;
    case "ObjectPattern":
      for (const pr of u.properties) declareNames(pr.type === "RestElement" ? pr : (pr.value as Node), fn);
      return;
    case "ArrayPattern":
      for (const e of u.elements) if (e) declareNames(e, fn);
      return;
    default:
      return;
  }
}

function stateFor(init: Node, taints: Taint[], fn: FnCtx, fc: FileCtx): VarState {
  const shape = shapeOf(init, fn, fc) ?? undefined;
  return { taints, safe: taints.length === 0 && isSafeExpr(init, fn, fc), shape, def: init };
}

/** Convert taints flowing into a binding: add a pass step unless the source appeared in this same expression. */
function carry(taints: Taint[], name: string, at: Node, fc: FileCtx): Taint[] {
  return taints.map((x) => {
    const steps: FlowStep[] = x.fresh ? x.steps : [...x.steps, fc.step("pass", name, at)];
    return { ...x, steps, vars: [...x.vars, name], fresh: false };
  });
}

function bindPattern(id: Node, init: Node, fn: FnCtx, fc: FileCtx, declare: boolean, mode: "value" | "element" = "value"): void {
  let taints = taintOf(init, fn, fc);
  if (mode === "element") taints = taints.map((x) => ({ ...x, whole: false }));
  if (id.type === "Identifier") {
    const st = stateFor(init, carry(taints, id.name, id, fc), fn, fc);
    if (mode === "element") {
      st.shape = undefined;
      st.safe = false;
    }
    if (declare) fn.scope.declare(id.name, st);
    else fn.scope.assign(id.name, st);
    return;
  }
  bindTaintsToPattern(id, taints, fn, fc, id, declare);
}

/** Destructuring: `const { id } = req.query` -> id carries req.query.id. */
function bindTaintsToPattern(p: Node, taints: Taint[], fn: FnCtx, fc: FileCtx, at: Node, declare: boolean): void {
  const set = (name: string, ts: Taint[]) => {
    const st: VarState = { taints: carry(ts, name, at, fc), safe: false };
    if (declare) fn.scope.declare(name, st);
    else fn.scope.assign(name, st);
  };
  switch (p.type) {
    case "Identifier":
      set(p.name, taints);
      return;
    case "AssignmentPattern":
      bindTaintsToPattern(p.left, taints, fn, fc, at, declare);
      return;
    case "RestElement":
      bindTaintsToPattern(p.argument, taints, fn, fc, at, declare);
      return;
    case "ObjectPattern":
      for (const prop of p.properties) {
        if (prop.type === "RestElement") {
          bindTaintsToPattern(prop.argument, taints, fn, fc, at, declare);
          continue;
        }
        const key = keyName(prop);
        const sub = taints.map((x) => {
          if (!key || !(x.fresh || (x.whole && x.steps.length === 1))) return { ...x, whole: false };
          const label = `${x.label}.${key}`;
          return { ...x, label, whole: false, vars: [...x.vars, label], steps: [{ ...x.steps[0], label }, ...x.steps.slice(1)] };
        });
        bindTaintsToPattern(prop.value as Node, sub, fn, fc, at, declare);
      }
      return;
    case "ArrayPattern":
      for (const e of p.elements) if (e) bindTaintsToPattern(e, taints.map((x) => ({ ...x, whole: false })), fn, fc, at, declare);
      return;
    default:
      return;
  }
}

function bindAssignment(n: t.AssignmentExpression, fn: FnCtx, fc: FileCtx): void {
  const left = n.left as Node;
  if (left.type === "Identifier") {
    if (n.operator === "=") {
      bindPattern(left, n.right, fn, fc, false);
      return;
    }
    if (n.operator === "+=") {
      const prev = fn.scope.lookup(left.name);
      const added = carry(taintOf(n.right, fn, fc), left.name, left, fc);
      const taints = [...(prev?.taints ?? []), ...added].slice(0, 3);
      let shape = prev?.shape;
      const rs = shapeOf(n.right, fn, fc);
      if (shape) {
        shape = { text: shape.text + (rs?.text ?? ""), unsafe: [...shape.unsafe], built: true };
        if (rs) shape.unsafe.push(...rs.unsafe);
        else if (!isSafeExpr(n.right, fn, fc)) shape.unsafe.push(n.right);
        capShape(shape);
      }
      fn.scope.assign(left.name, {
        taints,
        safe: !!prev?.safe && taints.length === 0 && isSafeExpr(n.right, fn, fc),
        shape,
        def: prev?.def,
      });
      return;
    }
    fn.scope.assign(left.name, { taints: [], safe: true });
    return;
  }
  if (isPattern(left) && n.operator === "=") {
    bindTaintsToPattern(left, taintOf(n.right, fn, fc), fn, fc, left, false);
  }
}

/** Record values passed to validation-like calls: isInt(id), /re/.test(x), allowList.includes(url). */
function noteGuards(n: t.CallExpression | t.OptionalCallExpression, fn: FnCtx, fc: FileCtx): void {
  const name = calleeName(n);
  if (!name || !GUARD_CALL.test(name)) return;
  const callee = unwrap(n.callee as Node);
  if (name === "parse" && !(callee && isMember(callee))) return;
  const add = (x: Node | null | undefined) => {
    const u = unwrap(x);
    if (!u) return;
    if (u.type === "Identifier") fn.guards.add(u.name);
    else if (isMember(u) && memberPath(u)) fn.guards.add(fc.text(u, 60));
  };
  if (name === "match" && callee && isMember(callee)) add(callee.object);
  else for (const a of n.arguments) add(a as Node);
}

/** Collect `import x from "m"`, `const x = require("m")`, `const { a } = require("m")`; tag exported functions. */
function collectImports(ast: t.File, fc: FileCtx): void {
  const requireSource = (init: Node | null | undefined): { source: string; member: string | null } | null => {
    let u = unwrap(init);
    if (u && u.type === "AwaitExpression") u = unwrap(u.argument);
    let member: string | null = null;
    if (u && isMember(u)) {
      member = propName(u);
      u = unwrap(u.object);
    }
    if (u && isCall(u)) {
      const c = unwrap(u.callee as Node);
      const isReq = (c && c.type === "Identifier" && c.name === "require") || (c && c.type === "Import");
      const src = stringValue(u.arguments[0] as Node);
      if (isReq && src !== null) return { source: src, member };
    }
    if (u && u.type === "ImportExpression") {
      const src = stringValue(u.source);
      if (src !== null) return { source: src, member };
    }
    return null;
  };

  const tagExport = (decl: Node | null | undefined, name: string) => {
    const u = unwrap(decl);
    if (u && isFunction(u)) (u as Node & { _exportName?: string })._exportName = name;
  };

  const walk = (n: Node | null | undefined, depth: number): void => {
    if (!n || depth > 200 || isTypeOnly(n.type)) return;
    if (n.type === "ImportDeclaration") {
      const source = n.source.value;
      for (const s of n.specifiers) {
        if (s.type === "ImportDefaultSpecifier") fc.imports.set(s.local.name, { source, imported: "default" });
        else if (s.type === "ImportNamespaceSpecifier") fc.imports.set(s.local.name, { source, imported: "*" });
        else {
          const imported = s.imported.type === "Identifier" ? s.imported.name : s.imported.value;
          fc.imports.set(s.local.name, { source, imported });
        }
      }
      return;
    }
    if (n.type === "VariableDeclarator") {
      const r = requireSource(n.init);
      if (r) {
        if (n.id.type === "Identifier") fc.imports.set(n.id.name, { source: r.source, imported: r.member ?? "*" });
        else if (n.id.type === "ObjectPattern") {
          for (const p of n.id.properties) {
            if (p.type !== "ObjectProperty") continue;
            const key = keyName(p);
            const v = p.value.type === "AssignmentPattern" ? p.value.left : p.value;
            if (key && v.type === "Identifier") fc.imports.set(v.name, { source: r.source, imported: key });
          }
        }
      }
      if (n.id.type === "Identifier" && /^[A-Z]+$/.test(n.id.name) && HTTP_EXPORTS.has(n.id.name)) {
        // handled by export tagging below
      }
    }
    if (n.type === "ExportNamedDeclaration" && n.declaration) {
      const d = n.declaration;
      if (d.type === "FunctionDeclaration" && d.id) tagExport(d, d.id.name);
      if (d.type === "VariableDeclaration") {
        for (const v of d.declarations) if (v.id.type === "Identifier") tagExport(v.init, v.id.name);
      }
    }
    if (n.type === "ExportDefaultDeclaration") {
      tagExport(n.declaration as Node, "default");
      const dd = unwrap(n.declaration as Node);
      if (dd && dd.type === "Identifier") defaultExportIdent = dd.name;
    }
    const keys = t.VISITOR_KEYS[n.type] ?? [];
    for (const k of keys) {
      if (SKIP_KEYS.has(k)) continue;
      const v = (n as unknown as Record<string, unknown>)[k];
      if (Array.isArray(v)) {
        for (const c of v) if (c && typeof c === "object" && "type" in c) walk(c as Node, depth + 1);
      } else if (v && typeof v === "object" && "type" in v) walk(v as Node, depth + 1);
    }
  };
  let defaultExportIdent: string | null = null;
  walk(ast.program, 0);
  // `function Page(props) {...}; export default Page;`
  if (defaultExportIdent) {
    for (const stmt of ast.program.body) {
      if (stmt.type === "FunctionDeclaration" && stmt.id?.name === defaultExportIdent) tagExport(stmt, "default");
      if (stmt.type === "VariableDeclaration") {
        for (const v of stmt.declarations) if (v.id.type === "Identifier" && v.id.name === defaultExportIdent) tagExport(v.init, "default");
      }
    }
  }
  // Exported HTTP-method handlers in Next route files may also be `export { handler as GET }`.
  for (const stmt of ast.program.body) {
    if (stmt.type !== "ExportNamedDeclaration" || stmt.declaration) continue;
    for (const s of stmt.specifiers) {
      if (s.type !== "ExportSpecifier") continue;
      const exported = s.exported.type === "Identifier" ? s.exported.name : s.exported.value;
      const local = s.local.type === "Identifier" ? s.local.name : s.local.value;
      for (const st of ast.program.body) {
        if (st.type === "FunctionDeclaration" && st.id?.name === local) tagExport(st, exported);
        if (st.type === "VariableDeclaration") {
          for (const v of st.declarations) if (v.id.type === "Identifier" && v.id.name === local) tagExport(v.init, exported);
        }
      }
    }
  }
}



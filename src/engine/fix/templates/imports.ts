/** Finds or adds an import/require binding in the file's own module style. */
import type * as t from "@babel/types";
import { stringValue, type Node } from "../../detectors/code/ast";
import { lineStart, mentions, quote, src, type Style } from "../ast";
import type { Edit } from "../edit";
import type { TemplateCtx } from "./types";

export interface Need {
  module: string;
  /** "default" covers default and namespace imports; "named" one export of the module. */
  kind: "default" | "named";
  /** The export for "named"; the preferred local name for "default". */
  name: string;
}

export interface Binding {
  /** Expression to use in code (`execFile`, `cp.execFile`, `path`). */
  expr: string;
  edits: Edit[];
  added: boolean;
}

const sameModule = (s: string, m: string) => s === m || s === `node:${m}` || `node:${s}` === m;

function requireOf(n: Node | null | undefined): string | null {
  if (!n || n.type !== "CallExpression" || n.callee.type !== "Identifier" || n.callee.name !== "require") return null;
  return stringValue(n.arguments[0] as Node);
}

function semi(style: Style): string {
  return style.semi ? ";" : "";
}

/** Top-level statements that import or require something. */
function importStatements(ast: t.File): Node[] {
  return ast.program.body.filter((s) => {
    if (s.type === "ImportDeclaration") return true;
    if (s.type !== "VariableDeclaration") return false;
    return s.declarations.some((d) => {
      let init = d.init as Node | null | undefined;
      while (init && init.type === "MemberExpression") init = init.object as Node;
      return requireOf(init) !== null;
    });
  });
}

/** Offset of the line after the last top-level import, or after directives / a shebang. */
function insertionPoint(ctx: TemplateCtx): number {
  const imps = importStatements(ctx.ast);
  const content = ctx.content;
  const last = imps[imps.length - 1];
  let end: number;
  if (last) end = last.end ?? 0;
  else {
    const dirs = ctx.ast.program.directives;
    end = dirs.length ? (dirs[dirs.length - 1].end ?? 0) : 0;
    if (end === 0) {
      if (content.startsWith("#!")) {
        const nl = content.indexOf("\n");
        return nl < 0 ? content.length : nl + 1;
      }
      return 0;
    }
  }
  const nl = content.indexOf("\n", end);
  return nl < 0 ? content.length : nl + 1;
}

export function ensureBinding(ctx: TemplateCtx, need: Need): Binding | null {
  const { ast, content, style } = ctx;
  for (const s of ast.program.body) {
    if (s.type === "ImportDeclaration" && sameModule(s.source.value, need.module) && s.importKind !== "type") {
      for (const sp of s.specifiers) {
        if (need.kind === "default" && (sp.type === "ImportDefaultSpecifier" || sp.type === "ImportNamespaceSpecifier")) return { expr: sp.local.name, edits: [], added: false };
        if (need.kind === "named" && sp.type === "ImportSpecifier" && (sp.imported.type === "Identifier" ? sp.imported.name : sp.imported.value) === need.name) {
          return { expr: sp.local.name, edits: [], added: false };
        }
        if (need.kind === "named" && sp.type === "ImportNamespaceSpecifier") return { expr: `${sp.local.name}.${need.name}`, edits: [], added: false };
      }
    }
    if (s.type === "VariableDeclaration") {
      for (const d of s.declarations) {
        const init = d.init as Node | null | undefined;
        if (need.kind === "named" && d.id.type === "Identifier" && init && init.type === "MemberExpression" && !init.computed &&
          init.property.type === "Identifier" && init.property.name === need.name && sameModule(requireOf(init.object as Node) ?? "", need.module)) {
          return { expr: d.id.name, edits: [], added: false };
        }
        const mod = requireOf(init);
        if (mod && sameModule(mod, need.module)) {
          if (d.id.type === "Identifier") return { expr: need.kind === "named" ? `${d.id.name}.${need.name}` : d.id.name, edits: [], added: false };
          if (d.id.type === "ObjectPattern" && need.kind === "named") {
            for (const p of d.id.properties) {
              if (p.type === "ObjectProperty" && p.key.type === "Identifier" && p.key.name === need.name && p.value.type === "Identifier") {
                return { expr: p.value.name, edits: [], added: false };
              }
            }
          }
        }
      }
    }
  }
  const local = need.name;
  if (mentions(content, local)) return null; // the name is taken by something else
  const q = (m: string) => quote(m, style);
  // Extend an existing import / destructuring of the same module.
  if (need.kind === "named") {
    for (const s of ast.program.body) {
      if (s.type === "ImportDeclaration" && sameModule(s.source.value, need.module) && s.importKind !== "type") {
        const named = s.specifiers.filter((sp) => sp.type === "ImportSpecifier");
        const lastSp = named[named.length - 1];
        if (lastSp) return { expr: local, edits: [{ start: lastSp.end ?? 0, end: lastSp.end ?? 0, text: `, ${local}` }], added: true };
      }
      if (s.type === "VariableDeclaration") {
        for (const d of s.declarations) {
          const mod = requireOf(d.init as Node);
          if (mod && sameModule(mod, need.module) && d.id.type === "ObjectPattern" && d.id.properties.length) {
            const lastP = d.id.properties[d.id.properties.length - 1];
            if (lastP.type === "RestElement") return null;
            return { expr: local, edits: [{ start: lastP.end ?? 0, end: lastP.end ?? 0, text: `, ${local}` }], added: true };
          }
          // const exec = require("child_process").exec  ->  add a sibling line in the same style
          const init = d.init as Node | null | undefined;
          if (init && init.type === "MemberExpression" && sameModule(requireOf(init.object as Node) ?? "", need.module)) {
            const kw = s.kind;
            const lineEnd = content.indexOf("\n", s.end ?? 0);
            const at = lineEnd < 0 ? content.length : lineEnd + 1;
            const text = `${kw} ${local} = require(${q(need.module)}).${need.name}${semi(style)}${style.eol}`;
            return { expr: local, edits: [{ start: at, end: at, text: lineEnd < 0 ? style.eol + text : text }], added: true };
          }
        }
      }
    }
  }
  const at = insertionPoint(ctx);
  let text: string;
  if (style.esm || (style.ts && importStatements(ast).length === 0 && !/\brequire\s*\(/.test(content))) {
    if (need.kind === "named") text = `import { ${local} } from ${q(need.module)}${semi(style)}`;
    else if (style.ts && /^(node:)?(path|fs|child_process|crypto|url|os)$/.test(need.module)) text = `import * as ${local} from ${q(need.module)}${semi(style)}`;
    else text = `import ${local} from ${q(need.module)}${semi(style)}`;
  } else {
    const kw = /\bconst\s/.test(content) ? "const" : "var";
    text = need.kind === "named" ? `${kw} { ${local} } = require(${q(need.module)})${semi(style)}` : `${kw} ${local} = require(${q(need.module)})${semi(style)}`;
  }
  return { expr: local, edits: [{ start: at, end: at, text: text + style.eol }], added: true };
}

/** Text of the line(s) a node starts on, from the start of its first line. */
export function lineStartOf(content: string, n: Node): number {
  return lineStart(content, n.loc?.start.line ?? 1);
}

export { src };

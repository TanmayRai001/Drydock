/**
 * inject.code: eval() of request data used as a number becomes Number()/parseInt() (with a NaN
 * check), eval() of JSON-looking data becomes JSON.parse(), node-serialize's unserialize()
 * becomes JSON.parse(). Anything else gets no patch.
 */
import type * as t from "@babel/types";
import { isMember, memberPath, propName, unwrap } from "../../detectors/code/ast";
import { enclosingStatement, mentions, responseName, src, type Node } from "../ast";
import { importedModules } from "./sql";
import { insertAfterNode, locate, scopeOf, semi } from "./common";
import type { Template, TemplateCtx } from "./types";

const INT_NAME = /(count|qty|quantity|age|year|month|day|page|limit|offset|size|index|idx|num|number|port|id)$/i;
const NUM_NAME = /(tax|amount|price|cost|total|percent|percentage|rate|ratio|score|weight|height|width|balance|salary|fee|value|count|qty|quantity|num|number|limit|offset|page|age|year)/i;
const JSON_NAME = /(json|data|payload|obj|object|config|settings|options|parsed|body|state)/i;

function isEval(n: Node): n is t.CallExpression {
  if (n.type !== "CallExpression") return false;
  const c = unwrap(n.callee as Node);
  if (c && c.type === "Identifier") return c.name === "eval";
  const p = c && isMember(c) ? memberPath(c) : null;
  return !!p && p.length === 2 && (p[0] === "window" || p[0] === "globalThis") && p[1] === "eval";
}

function isUnserialize(ctx: TemplateCtx, n: Node): boolean {
  if (n.type !== "CallExpression") return false;
  const c = unwrap(n.callee as Node);
  return !!c && isMember(c) && propName(c) === "unserialize" && importedModules(ctx.ast).has("node-serialize");
}

const escapeRe = (s: string) => s.replace(/[$]/g, "\\$");

export const codeTemplate: Template = (ctx) => {
  const loc = locate(ctx, (n) => isEval(n) || isUnserialize(ctx, n));
  if (!loc) return null;
  const call = loc.node as t.CallExpression;
  if (call.arguments.length !== 1 || call.arguments[0].type === "SpreadElement") return null;
  const arg = call.arguments[0] as Node;

  if (isUnserialize(ctx, call)) {
    return {
      edits: [{ start: call.start ?? 0, end: call.end ?? 0, text: `JSON.parse(${src(ctx.content, arg)})` }],
      summary: "Reads the uploaded data with JSON.parse instead of node-serialize, whose unserialize() runs functions embedded in the input. Plain data parses the same way.",
      followUps: ["Remove the node-serialize dependency if nothing else uses it."],
    };
  }

  // eval("(" + x + ")") is the old idiom for parsing JSON.
  const u = unwrap(arg);
  if (u && u.type === "BinaryExpression" && u.operator === "+") {
    const l = unwrap(u.left as Node);
    const r = unwrap(u.right);
    if (l && l.type === "BinaryExpression" && l.operator === "+" && unwrap(l.left as Node)?.type === "StringLiteral" && (unwrap(l.left as Node) as t.StringLiteral).value === "(" && r?.type === "StringLiteral" && r.value === ")") {
      return {
        edits: [{ start: call.start ?? 0, end: call.end ?? 0, text: `JSON.parse(${src(ctx.content, l.right as Node)})` }],
        summary: "Parses the value with JSON.parse instead of running it with eval(), so it can only ever be data.",
        followUps: [],
      };
    }
  }

  const parent = loc.parents[loc.parents.length - 1];
  const argText = src(ctx.content, arg);
  const scope = scopeOf(loc);
  const scopeText = src(ctx.content, scope);
  if (parent && parent.type === "VariableDeclarator" && parent.init === call && parent.id.type === "Identifier") {
    const name = parent.id.name;
    const after = ctx.content.slice(call.end ?? 0, scope.end ?? ctx.content.length);
    const n = escapeRe(name);
    const nanCheck = new RegExp(`\\b(Number\\.)?isNaN\\(\\s*${n}\\s*\\)|Number\\.is(Finite|Integer|SafeInteger)\\(\\s*${n}\\s*\\)`).test(after);
    const numericUse = new RegExp(`(?<![\\w$.])${n}\\s*([<>]=?|[-*/%])\\s*[\\w(]|[<>]=?\\s*${n}(?![\\w$])|[-*/%]\\s*${n}(?![\\w$])`).test(after);
    const numeric = nanCheck || numericUse || NUM_NAME.test(name) || NUM_NAME.test(argText);
    if (numeric && (nanCheck || numericUse)) {
      const int = INT_NAME.test(name) && !NUM_NAME.test(name.replace(INT_NAME, ""));
      // Number("") is 0, so an empty box would be saved as 0. eval("") gave undefined, which the
      // NaN check rejects; "|| NaN" keeps it that way. parseInt("") is NaN already.
      const text = int ? `parseInt(${argText}, 10)` : `Number(String(${argText}).trim() || NaN)`;
      const edits = [{ start: call.start ?? 0, end: call.end ?? 0, text }];
      if (!nanCheck) {
        const res = responseName(loc.parents);
        const decl = loc.parents[loc.parents.length - 2];
        const es = decl ? enclosingStatement(decl, loc.parents.slice(0, -2)) : null;
        if (!res || !es || !mentions(scopeText, res)) return null;
        const q = ctx.style.quote;
        const check = insertAfterNode(ctx, es.stmt, [`if (Number.isNaN(${name})) return ${res}.status(400).send(${q}Invalid number${q})${semi(ctx.style)}`]);
        if (!check) return null;
        edits.push(check);
      }
      return {
        edits,
        summary: `Reads ${name} with ${int ? "parseInt(…, 10)" : "Number()"} instead of eval(), so the request can only supply a number, never code.${nanCheck ? " The existing isNaN check still rejects anything that isn't a number." : " Non-numbers are rejected with a 400 response."}${int ? "" : " An empty value counts as not a number, so it is rejected too."}`,
        followUps: [],
      };
    }
    if (JSON_NAME.test(name) && !numeric) {
      return {
        edits: [{ start: call.start ?? 0, end: call.end ?? 0, text: `JSON.parse(${argText})` }],
        summary: "Parses the value with JSON.parse instead of running it with eval(), so it can only ever be data.",
        followUps: [],
      };
    }
  }
  return null;
};

/**
 * inject.command: `exec(\`ping -c 2 ${host}\`)` becomes `execFile("ping", ["-c", "2", host])`
 * when the command is a fixed program plus plain arguments (no pipes, redirects, globs or
 * variables for the shell to expand).
 */
import type * as t from "@babel/types";
import { isCall, isMember, propName, stringValue, unwrap } from "../../detectors/code/ast";
import { quote, src, templateText, type Node } from "../ast";
import type { Edit } from "../edit";
import { ensureBinding } from "./imports";
import { locate } from "./common";
import { stringParts } from "./sql";
import type { Template, TemplateCtx } from "./types";

type Piece = { text: string } | { expr: Node };

const SHELL_META = /[|&;<>()$`\\*?[\]{}~#!\n\r]/;

/** Splits a shell command template into words. Null if the shell would do more than split on spaces. */
export function shellWords(parts: ({ text: string } | { expr: Node })[]): Piece[][] | null {
  const words: Piece[][] = [];
  let cur: Piece[] = [];
  let quoteCh: string | null = null;
  let quotedWord = false;
  const pushText = (s: string) => {
    const last = cur[cur.length - 1];
    if (last && "text" in last) last.text += s;
    else cur.push({ text: s });
  };
  const end = () => {
    if (cur.length || quotedWord) words.push(cur.length ? cur : [{ text: "" }]);
    cur = [];
    quotedWord = false;
  };
  for (const p of parts) {
    if ("expr" in p) {
      cur.push(p);
      continue;
    }
    for (const c of p.text) {
      if (quoteCh) {
        if (c === quoteCh) quoteCh = null;
        else if (quoteCh === '"' && /[$`\\!]/.test(c)) return null;
        else pushText(c);
        continue;
      }
      if (c === "'" || c === '"') {
        quoteCh = c;
        quotedWord = true;
        continue;
      }
      if (c === " " || c === "\t") {
        end();
        continue;
      }
      if (SHELL_META.test(c)) return null;
      pushText(c);
    }
  }
  if (quoteCh) return null;
  end();
  return words;
}

function argText(ctx: TemplateCtx, w: Piece[]): string {
  if (w.length === 1 && "text" in w[0]) return quote(w[0].text, ctx.style);
  if (w.length === 1 && "expr" in w[0]) return src(ctx.content, w[0].expr);
  return "`" + w.map((p) => ("text" in p ? templateText(p.text) : "${" + src(ctx.content, p.expr) + "}")).join("") + "`";
}

export const commandTemplate: Template = (ctx) => {
  const loc = locate(ctx, (n) => {
    if (!isCall(n)) return false;
    const c = unwrap(n.callee as Node);
    const name = c?.type === "Identifier" ? c.name : c && isMember(c) ? propName(c) : null;
    return name === "exec" || name === "execSync";
  });
  if (!loc) return null;
  const call = loc.node as t.CallExpression;
  const callee = unwrap(call.callee as Node);
  const arg = call.arguments[0] as Node | undefined;
  if (!callee || !arg || arg.type === "SpreadElement") return null;
  const parts = stringParts(arg);
  if (!parts || !parts.some((p) => "expr" in p)) return null;
  const words = shellWords(parts);
  if (!words || words.length === 0) return null;
  const prog = words[0];
  if (prog.length !== 1 || !("text" in prog[0]) || !/^[\w./-]+$/.test(prog[0].text)) return null;
  const sync = (callee.type === "Identifier" ? callee.name : propName(callee as t.MemberExpression)) === "execSync";
  const target = sync ? "execFileSync" : "execFile";
  const edits: Edit[] = [];

  if (callee.type === "Identifier") {
    // Only the child_process exec, however it was imported.
    const b0 = ensureBinding(ctx, { module: "child_process", kind: "named", name: sync ? "execSync" : "exec" });
    if (!b0 || b0.added || b0.expr !== callee.name) return null;
    const b = ensureBinding(ctx, { module: "child_process", kind: "named", name: target });
    if (!b) return null;
    edits.push(...b.edits, { start: callee.start ?? 0, end: callee.end ?? 0, text: b.expr });
  } else if (isMember(callee)) {
    const obj = unwrap(callee.object);
    const fromCp =
      (obj?.type === "Identifier" && ensureBinding(ctx, { module: "child_process", kind: "default", name: obj.name })?.expr === obj.name) ||
      (obj?.type === "CallExpression" && obj.callee.type === "Identifier" && obj.callee.name === "require" && /^(node:)?child_process$/.test(stringValue(obj.arguments[0] as Node) ?? ""));
    if (!fromCp) return null;
    edits.push({ start: callee.property.start ?? 0, end: callee.property.end ?? 0, text: target });
  } else return null;

  const args = words.slice(1).map((w) => argText(ctx, w));
  edits.push({ start: arg.start ?? 0, end: arg.end ?? 0, text: `${quote(prog[0].text, ctx.style)}, [${args.join(", ")}]` });
  return {
    edits,
    summary: `Runs ${prog[0].text} with ${target} and passes each argument separately, so no shell is involved and characters like ; | && in the user value are just text.`,
    followUps: [
      `Validate the user value against a strict pattern too: ${target} stops shell injection, but a value starting with "-" can still be read by ${prog[0].text} as an option.`,
    ],
  };
};

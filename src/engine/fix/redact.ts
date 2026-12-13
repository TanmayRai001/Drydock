/**
 * Redaction for everything the fix engine emits (context, patch before/after/diff, fix prompt).
 * Uses the same primitives as the scan-wide scrub (D7): every secret value in the file, the
 * secret literals the code rules registered, any secret pattern inside the text itself, and,
 * because context shows whole functions, string literals assigned to secret-looking names.
 */
import type * as t from "@babel/types";
import { findSecrets, maskEnvLine, redactAll, redactQuoted, secretValuesIn } from "../detectors/secrets";
import { keyName, stringValue, type Node } from "../detectors/code/ast";
import type { SourceFile } from "../types";
import { walk } from "./ast";

const SECRET_NAME = /(secret|passw(or)?d|passwd|pwd|token|api[_-]?key|apikey|private[_-]?key|access[_-]?key|credential|auth[_-]?key|signing[_-]?key|client[_-]?secret|cookie[_-]?key|session[_-]?key|salt)/i;

/** String literals that are assigned to secret-looking names or passed as a signing secret. */
export function sensitiveLiterals(ast: t.File | null): string[] {
  if (!ast) return [];
  const out = new Set<string>();
  const add = (n: Node | null | undefined) => {
    const v = stringValue(n ?? null);
    if (v && v.length >= 3 && !/^(process\.env|true|false|none|null|undefined)$/i.test(v)) out.add(v);
  };
  walk(ast, (n) => {
    if (n.type === "ObjectProperty") {
      const k = keyName(n);
      if (k && SECRET_NAME.test(k)) add(n.value as Node);
    } else if (n.type === "VariableDeclarator" && n.id.type === "Identifier" && SECRET_NAME.test(n.id.name)) {
      add(n.init);
    } else if (n.type === "AssignmentExpression") {
      const l = n.left;
      const name = l.type === "Identifier" ? l.name : l.type === "MemberExpression" && l.property.type === "Identifier" ? l.property.name : "";
      if (name && SECRET_NAME.test(name)) add(n.right);
    } else if (n.type === "CallExpression") {
      const c = n.callee;
      const m = c.type === "MemberExpression" && c.property.type === "Identifier" ? c.property.name : "";
      if (m === "sign" || m === "verify") add(n.arguments[1] as Node);
    } else if (n.type === "LogicalExpression" && (n.operator === "||" || n.operator === "??")) {
      // process.env.JWT_SECRET || "fallback"
      const l = n.left;
      if (l.type === "MemberExpression" && l.object.type === "MemberExpression" && l.object.property.type === "Identifier" && l.object.property.name === "env") add(n.right);
    }
  });
  return [...out];
}

export interface Redactor {
  (text: string): string;
  /** Raw values that must never appear in output (for leak checks). */
  values: string[];
  literals: string[];
  /** True when a raw secret (or a long fragment of one) is still in `text`. */
  leaks(text: string): boolean;
}

function fragments(v: string): string[] {
  return v.split(/\r?\n|\\n|\\r/).map((f) => f.trim()).filter((f) => f.length >= 8);
}

export function makeRedactor(file: SourceFile, ast: t.File | null, extraLiterals: string[] = []): Redactor {
  const values = secretValuesIn(file.content, file.kind);
  const literals = [...new Set([...extraLiterals, ...sensitiveLiterals(ast)])].filter(Boolean);
  // Longest first, so a literal that contains another is masked whole.
  literals.sort((a, b) => b.length - a.length);
  const frags = [...values.flatMap((v) => [v, ...fragments(v)]), ...literals.filter((l) => l.length >= 8)];
  const r = ((text: string): string => {
    let out = values.length ? redactAll(text, values) : text;
    if (literals.length) out = redactQuoted(out, literals);
    const own = findSecrets(out, { generic: true, maxGeneric: Number.POSITIVE_INFINITY }).flatMap((m) => [m.value, ...m.related]);
    if (own.length) out = redactAll(out, own);
    // Env files: mask every value, as their snippets do. Only names that look sensitive are in
    // `values`, so SMTP_PASS=... or ADMIN_PIN=... would otherwise reach the context and prompt.
    if (file.kind === "env") out = out.split("\n").map(maskEnvLine).join("\n");
    return out;
  }) as Redactor;
  r.values = values;
  r.literals = literals;
  r.leaks = (text: string) => frags.some((f) => f.length >= 8 && text.includes(f)) || findSecrets(text).length > 0;
  return r;
}

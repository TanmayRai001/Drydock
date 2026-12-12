import type * as t from "@babel/types";
import { VISITOR_KEYS } from "@babel/types";
import type { SourceFile } from "../../types";
import { keyName, stringValue, type Node } from "./ast";
import type { ConfigSecret } from "./model";

const SECRET_KEY = /^(cookie|session|jwt|token|auth|app)?[_-]?secret([_-]?key)?$|^secret[_-]?key$/i;

/**
 * Index `{ cookieSecret: "literal" }`-style properties across non-test project files, so a session or JWT
 * call in server.js that reads `config.cookieSecret` can be traced to the hardcoded value in config/*.js.
 */
export function collectConfigSecrets(files: { file: SourceFile; ast: t.File | null }[]): Map<string, ConfigSecret> {
  const out = new Map<string, ConfigSecret>();
  for (const { file, ast } of files) {
    if (!ast || file.inTestCode) continue;
    const visit = (n: Node, depth: number): void => {
      if (depth > 60) return;
      if (n.type === "ObjectProperty") {
        const k = keyName(n);
        const v = stringValue(n.value as Node);
        if (k && v && v.length >= 4 && SECRET_KEY.test(k) && !out.has(k)) {
          out.set(k, { file: file.path, line: n.loc?.start.line ?? 1, value: v });
        }
      }
      for (const key of VISITOR_KEYS[n.type] ?? []) {
        const c = (n as unknown as Record<string, unknown>)[key];
        if (Array.isArray(c)) {
          for (const x of c) if (x && typeof x === "object" && "type" in x) visit(x as Node, depth + 1);
        } else if (c && typeof c === "object" && "type" in c) visit(c as Node, depth + 1);
      }
    };
    visit(ast.program, 0);
  }
  return out;
}

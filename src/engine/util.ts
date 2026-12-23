import { createHash } from "node:crypto";
import type { SnippetLine } from "./types";

/** Lines around `line` (1-based), with the hit line(s) marked. */
export function snippetAt(content: string, line: number, context = 3, endLine = line): SnippetLine[] {
  const lines = content.split(/\r?\n/);
  // The newline that ends the last line does not start another one.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const start = Math.max(1, line - context);
  const end = Math.min(lines.length, endLine + context);
  const out: SnippetLine[] = [];
  for (let n = start; n <= end; n++) {
    // Cap very long lines (minified code) so payloads stay small.
    const raw = lines[n - 1] ?? "";
    out.push({ n, text: raw.length > 240 ? raw.slice(0, 240) + " …" : raw, hit: n >= line && n <= endLine });
  }
  return out;
}

/** Stable id for a finding, so the same issue keeps its id between scans. */
export function findingId(ruleId: string, file: string, line: number, extra = ""): string {
  return createHash("sha256").update(`${ruleId}|${file}|${line}|${extra}`).digest("hex").slice(0, 12);
}

/** Keep the first 4 characters of a secret and mask the rest. Never return the full value. */
export function redact(secret: string): string {
  const keep = Math.min(4, Math.floor(secret.length / 4));
  return secret.slice(0, keep) + "•".repeat(Math.min(16, Math.max(4, secret.length - keep)));
}

/** Replace every occurrence of `secret` in `text` with its redacted form. */
export function redactIn(text: string, secret: string): string {
  return secret ? text.split(secret).join(redact(secret)) : text;
}

const TEST_PATH = /(^|\/)(__tests__|__mocks__|tests?|spec|specs|fixtures?|examples?|mocks?|e2e|cypress|docs?|samples?|demo)(\/|$)|\.(test|spec|stories)\.[cm]?[jt]sx?$/i;
export function isTestPath(p: string): boolean {
  return TEST_PATH.test(p);
}

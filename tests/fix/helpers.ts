import { analyzeCode } from "../../src/engine/detectors/code";
import { attachFixes } from "../../src/engine/fix";
import type { Finding, SourceFile } from "../../src/engine/types";
import { isTestPath } from "../../src/engine/util";

export function file(content: string, path = "src/server.js"): SourceFile {
  return { path, abs: `/virtual/${path}`, content, inTestCode: isTestPath(path), kind: "code" };
}

/** Scan one inline file, attach fixes, return the findings of `rule` (all rules when omitted). */
export function fixed(code: string, rule?: string, path = "src/server.js", extra: SourceFile[] = []): Finding[] {
  const f = file(code, path);
  const findings = analyzeCode([f, ...extra]).findings.filter((x) => x.file === path);
  const out = attachFixes([f, ...extra], findings);
  return rule ? out.filter((x) => x.ruleId === rule) : out;
}

/** The changed lines of a patch as "-old" / "+new" strings (no context, no headers). */
export function changes(f: Finding): string[] {
  if (!f.patch) return [];
  return f.patch.diff.split("\n").filter((l) => /^[-+](?![-+]{2} [ab]\/)/.test(l));
}

/** Apply a finding's patch to the original content (before must match lines startLine..endLine). */
export function apply(content: string, f: Finding): string {
  const p = f.patch!;
  const lines = content.split("\n");
  const region = lines.slice(p.startLine - 1, p.endLine).join("\n");
  if (region !== p.before) throw new Error("patch.before does not match the file");
  return [...lines.slice(0, p.startLine - 1), p.after, ...lines.slice(p.endLine)].join("\n");
}

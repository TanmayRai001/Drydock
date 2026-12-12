import { analyzeCode } from "../../src/engine/detectors/code";
import type { Finding } from "../../src/engine/types";
import { isTestPath } from "../../src/engine/util";

/** Run the code detector on one inline source file. */
export function scan(code: string, path = "src/server.js"): Finding[] {
  return analyzeCode([{ path, abs: `/virtual/${path}`, content: code, inTestCode: isTestPath(path), kind: "code" }]).findings;
}

/** Findings of one rule. */
export function scanRule(rule: string, code: string, path?: string): Finding[] {
  return scan(code, path).filter((f) => f.ruleId === rule);
}

/** Compact flow representation for assertions: "source:3:req.query.id > pass:4:sql > sink:5:db.query(…)". */
export function flowStr(f: Finding): string {
  return (f.flow ?? []).map((s) => `${s.kind}:${s.line}:${s.label}`).join(" > ");
}

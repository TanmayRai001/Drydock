import type { RuleInfo } from "../types";
import { SECRET_RULES } from "./catalog-secrets";
import { CODE_RULES } from "./catalog-code";

/** Every rule the engine can report, keyed by id. Detectors must only emit ids listed here. */
export const RULES: Record<string, RuleInfo> = Object.fromEntries(
  [...SECRET_RULES, ...CODE_RULES].map((r) => [r.id, r]),
);

export function ruleInfo(id: string): RuleInfo {
  const r = RULES[id];
  if (!r) throw new Error(`Unknown rule id: ${id}`);
  return r;
}

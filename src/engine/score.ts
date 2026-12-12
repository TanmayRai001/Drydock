/**
 * Scoring and ordering. The maths is deliberately simple so the UI can
 * explain it in a sentence:
 *  - each severity has a weight (critical 25, high 12, medium 5, low 2);
 *  - per rule, the first finding costs its full weight and each extra one 40%
 *    of its weight, capped at 2x the rule's heaviest weight (ten copies of one
 *    mistake are one mistake to fix, not ten);
 *  - findings in tests, fixtures and examples are shown but not scored;
 *  - score = max(0, round(100 - total)).
 */
import { RULES } from "./rules/catalog";
import type { Finding, ScanResult, ScoreDeduction, Severity } from "./types";
import { SEVERITY_ORDER } from "./types";

export const SEVERITY_WEIGHT: Record<Severity, number> = { critical: 25, high: 12, medium: 5, low: 2 };
const EXTRA_FACTOR = 0.4;
const RULE_CAP_FACTOR = 2;

const sevRank = (s: Severity) => SEVERITY_ORDER.indexOf(s);

export function gradeFor(score: number): ScanResult["grade"] {
  if (score >= 90) return "A";
  if (score >= 75) return "B";
  if (score >= 60) return "C";
  if (score >= 40) return "D";
  return "F";
}

export interface ScoreResult {
  score: number;
  grade: ScanResult["grade"];
  /** Heaviest first. Points are rounded to one decimal for display. */
  deductions: ScoreDeduction[];
  /** All findings by severity, including unscored test-code ones. */
  counts: Record<Severity, number>;
}

export function scoreFindings(findings: Finding[]): ScoreResult {
  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of findings) counts[f.severity]++;

  const byRule = new Map<string, Finding[]>();
  for (const f of findings) {
    if (f.inTestCode) continue;
    const list = byRule.get(f.ruleId) ?? [];
    list.push(f);
    byRule.set(f.ruleId, list);
  }

  const deductions: ScoreDeduction[] = [];
  let total = 0;
  for (const [ruleId, list] of byRule) {
    // Heaviest finding first, so it is the one that costs full weight.
    const sorted = [...list].sort((a, b) => sevRank(a.severity) - sevRank(b.severity));
    let points = SEVERITY_WEIGHT[sorted[0].severity];
    for (const f of sorted.slice(1)) points += EXTRA_FACTOR * SEVERITY_WEIGHT[f.severity];
    points = Math.min(points, RULE_CAP_FACTOR * SEVERITY_WEIGHT[sorted[0].severity]);
    total += points;
    deductions.push({ ruleId, title: RULES[ruleId]?.title ?? ruleId, count: list.length, points: Math.round(points * 10) / 10 });
  }
  deductions.sort((a, b) => b.points - a.points || a.ruleId.localeCompare(b.ruleId));

  const score = Math.max(0, Math.round(100 - total));
  return { score, grade: gradeFor(score), deductions, counts };
}

/** Severity, then high confidence, then traced flow, then non-test, then path and line. */
export function compareFindings(a: Finding, b: Finding): number {
  return (
    sevRank(a.severity) - sevRank(b.severity) ||
    (a.confidence === b.confidence ? 0 : a.confidence === "high" ? -1 : 1) ||
    (!!a.flow === !!b.flow ? 0 : a.flow ? -1 : 1) ||
    (a.inTestCode === b.inTestCode ? 0 : a.inTestCode ? 1 : -1) ||
    (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
    a.line - b.line
  );
}

export function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort(compareFindings);
}

/**
 * The "fix these first" list: up to `n` non-test findings from a sorted list.
 * Within each severity tier, findings from rules not yet picked go first, so
 * three copies of one critical mistake don't crowd out a different critical
 * one. Distinctness never promotes a less severe finding over a more severe one.
 */
export function pickTop(sorted: Finding[], n = 3): string[] {
  const eligible = sorted.filter((f) => !f.inTestCode);
  const picked: Finding[] = [];
  const rules = new Set<string>();
  for (const sev of SEVERITY_ORDER) {
    const tier = eligible.filter((f) => f.severity === sev);
    const fresh = tier.filter((f) => {
      if (rules.has(f.ruleId)) return false;
      rules.add(f.ruleId);
      return true;
    });
    for (const f of [...fresh, ...tier.filter((f) => !fresh.includes(f))]) {
      if (picked.length >= n) break;
      picked.push(f);
    }
    if (picked.length >= n) break;
  }
  // Keep the overall severity order rather than pick order.
  return picked.sort(compareFindings).map((f) => f.id);
}

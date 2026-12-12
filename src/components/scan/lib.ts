import { RULES } from "@/engine/rules/catalog";
import type { Finding, RuleInfo, ScanResult, Severity } from "@/engine/types";
import { displayName } from "@/server/scan/target";

export const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
};

export const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

export interface RuleText {
  title: string;
  blastRadius: string;
  why: string;
  fix: string;
  cwe?: string;
  family: string;
  known: boolean;
}

/** Family guess from the rule id prefix, for rules the catalog doesn't know yet. */
function familyFromId(ruleId: string): string {
  const prefix = ruleId.split(/[.:/-]/)[0]?.toLowerCase();
  switch (prefix) {
    case "secret":
    case "secrets":
      return "Secrets";
    case "history":
      return "Git history";
    case "inject":
    case "injection":
      return "Injection";
    case "xss":
      return "Unsafe rendering";
    case "auth":
      return "Auth";
    case "config":
      return "Configuration";
    case "crypto":
      return "Crypto";
    case "redirect":
      return "Redirects";
    default:
      return "Other";
  }
}

/**
 * Plain-English text for a finding. The rule catalog is the source of truth; when a rule id
 * is missing (catalog still being filled), fall back to the finding's own title and
 * honest generic text instead of throwing.
 */
export function ruleText(f: Finding): RuleText {
  const r: RuleInfo | undefined = Object.prototype.hasOwnProperty.call(RULES, f.ruleId) ? RULES[f.ruleId] : undefined;
  if (r) {
    return { title: r.title, blastRadius: r.blastRadius, why: r.why, fix: r.fix, cwe: r.cwe, family: r.family, known: true };
  }
  return {
    title: f.title,
    blastRadius: "Depending on how this code is reached, an attacker may be able to abuse it. Review the flagged lines below.",
    why: "This pattern matched one of Shipcheck's security rules. A detailed explanation for this rule isn't available yet.",
    fix: "Review the flagged lines and apply the standard fix for this kind of issue before shipping.",
    family: familyFromId(f.ruleId),
    known: false,
  };
}

/** First sentence, for compact cards. */
export function firstSentence(text: string): string {
  const m = /^(.+?[.!?])(\s|$)/.exec(text.trim());
  return m ? m[1] : text.trim();
}

/** A canonical repository URL as the scanner produces it. Links are only built from these. */
export const GITHUB_REPO_URL = /^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

/** GitHub link to the scanned commit, or null unless both parts look exactly as expected. */
export function commitUrl(result: Pick<ScanResult, "target" | "commit">): string | null {
  if (!result.commit || !/^[0-9a-f]{7,40}$/.test(result.commit) || !GITHUB_REPO_URL.test(result.target)) return null;
  return `${result.target}/tree/${result.commit}`;
}

export function repoName(result: ScanResult): string {
  return displayName(result.target);
}

export function shortSha(sha?: string): string {
  return sha ? sha.slice(0, 7) : "";
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s - m * 60)} s`;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
}

/** Severity counts of scored (non-test) findings. The engine's `counts` also include test code. */
export function scoredCounts(result: ScanResult): Record<Severity, number> {
  const c: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of result.findings) if (!f.inTestCode) c[f.severity]++;
  return c;
}

export function sortFindings(list: Finding[]): Finding[] {
  return [...list].sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      Number(a.confidence === "medium") - Number(b.confidence === "medium") ||
      a.file.localeCompare(b.file) ||
      a.line - b.line,
  );
}

export function findingAnchor(id: string): string {
  return `finding-${id.replace(/[^A-Za-z0-9_-]/g, "")}`;
}

export function reportFileName(result: ScanResult, ext: string): string {
  const base = repoName(result).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "report";
  const sha = shortSha(result.commit);
  return `shipcheck-${base}${sha ? `-${sha}` : ""}.${ext}`;
}

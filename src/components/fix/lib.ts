import type { Finding, Patch, ScanResult } from "@/engine/types";
import { ruleText } from "@/components/scan/lib";
import { splitLines, type KnownLines } from "./diff";

/** Only verified patches are ever shown or exported as fixes. */
export function isVerified(patch: Patch | null | undefined): patch is Patch {
  return !!patch && !!patch.verification && patch.verification.verified === true;
}

/** Secrets and history findings: the key is already leaked, so rotating it comes first. */
export function isSecretFinding(f: Pick<Finding, "ruleId" | "commit">): boolean {
  return /^(secret|secrets|history)[.:/-]/i.test(f.ruleId) || !!f.commit;
}

const ROTATE_RE = /\b(rotate|revoke|regenerate|invalidate)\b/i;

/** Follow-ups with the rotate step first for secret findings. */
export function orderFollowUps(f: Pick<Finding, "ruleId" | "commit">, followUps: string[]): { first: string | null; rest: string[] } {
  const list = followUps.map((s) => s.trim()).filter(Boolean);
  if (!isSecretFinding(f)) return { first: null, rest: list };
  const i = list.findIndex((s) => ROTATE_RE.test(s));
  if (i < 0) {
    return { first: "Rotate this key first. It has been readable in the repository, so removing it from the code does not un-leak it.", rest: list };
  }
  return { first: list[i], rest: list.filter((_, k) => k !== i) };
}

/** Lines of the original file the scan captured (context window and snippet), for patch context. */
export function knownLines(f: Pick<Finding, "context" | "snippet">): KnownLines {
  const m = new Map<number, string>();
  // Snippets cut lines over 240 characters for display (ending in " …"), so those aren't the file's text.
  for (const l of f.snippet ?? []) if (!(l.text.length > 240 && l.text.endsWith(" …"))) m.set(l.n, l.text);
  if (f.context?.code) splitLines(f.context.code).forEach((t, i) => m.set(f.context!.startLine + i, t));
  return m;
}

/** A patch whose `before` holds a redacted secret can't match the real file with git apply. */
export function hasRedaction(p: Pick<Patch, "before">): boolean {
  return p.before.includes("••");
}

/**
 * The engine provides `fixPrompt`; for older stored reports without one, build an honest prompt
 * from the rule text and the flagged lines so "Copy fix prompt" always has something useful.
 */
export function fixPromptFor(f: Finding): string {
  if (f.fixPrompt && f.fixPrompt.trim()) return f.fixPrompt;
  const t = ruleText(f);
  const code = f.snippet.map((l) => `${l.hit ? ">" : " "} ${l.n} | ${l.text}`).join("\n");
  return [
    `Fix a security issue in ${f.file} at line ${f.line}: ${f.title}.`,
    "",
    `Why it is unsafe: ${t.why}`,
    `How to fix: ${t.fix}`,
    "",
    "Flagged code (secrets are redacted):",
    code,
    "",
    "Change only what is needed to remove the issue, keep behaviour the same for valid input, and don't add new dependencies. Show the updated code and explain anything I still need to do by hand.",
  ].join("\n");
}

/** The fix to export for a finding: its own verified patch, else a verified AI patch. */
export function exportPatch(f: Finding, aiPatch?: Patch | null): Patch | null {
  if (isVerified(f.patch)) return f.patch;
  if (isVerified(aiPatch)) return aiPatch;
  return null;
}

/** The scan result with verified AI patches filled in where a finding has no verified patch. */
export function withAiPatches(result: ScanResult, ai: ReadonlyMap<string, Patch>): ScanResult {
  if (!ai.size) return result;
  return {
    ...result,
    findings: result.findings.map((f) => {
      if (isVerified(f.patch)) return f;
      const p = ai.get(f.id);
      return isVerified(p) ? { ...f, patch: p } : f;
    }),
  };
}

export function download(content: string, type: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function lineRange(start: number, end: number): string {
  return start === end ? `line ${start}` : `lines ${start}–${end}`;
}

/** "owner/name" for a GitHub repository URL, else null. */
export function repoSlug(target: string): { owner: string; name: string } | null {
  const m = /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(target);
  return m ? { owner: m[1], name: m[2] } : null;
}

/**
 * GitHub's new-token page with everything but the repository filled in: the two permissions a Fix
 * PR needs and a short expiry. Parameters are from GitHub's "managing personal access tokens" docs.
 */
export function newTokenUrl(target: string): string {
  const params = new URLSearchParams({ name: "Drydock fix", description: "Open one Drydock fix pull request", expires_in: "7", contents: "write", pull_requests: "write" });
  const repo = repoSlug(target);
  if (repo) params.set("target_name", repo.owner);
  return `https://github.com/settings/personal-access-tokens/new?${params}`;
}

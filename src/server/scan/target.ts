/**
 * Early validation of the scan target. The engine validates again; this layer exists so
 * obviously bad input is rejected before it costs a rate-limit slot or a scanner slot.
 *
 * Pure string logic, no Node imports: the scan form reuses it to normalise input.
 */

import { parseGitHubUrl } from "@/engine/github-url";

export type TargetCheck =
  | { ok: true; target: string; kind: "github"; owner: string; repo: string }
  | { ok: true; target: string; kind: "local" }
  | { ok: false; reason: string };

/**
 * Accepts "https://github.com/owner/repo", with or without a trailing slash, ".git" or a
 * "/tree/<branch>" suffix, plus the friendly forms "github.com/owner/repo", "www.github.com/…",
 * "http://github.com/…" and "owner/repo". Returns the canonical https URL.
 *
 * This layer only rewrites friendly forms; whether the result is a scannable repository URL is
 * decided by the engine's parseGitHubUrl, the single source of truth shared with the server.
 */
export function normalizeGitHubUrl(input: string): string | null {
  let s = input.trim();
  if (!s || s.length > 300) return null;
  // Control characters and whitespace inside the value are never part of a repo URL.
  if (/[\s\u0000-\u001f\u007f]/.test(s)) return null;
  if (/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(s)) s = `https://github.com/${s}`;
  else if (/^(www\.)?github\.com\//i.test(s)) s = `https://${s}`;
  s = s.replace(/^http:\/\//i, "https://").replace(/^https:\/\/www\.github\.com\//i, "https://github.com/");
  s = s.replace(/\/+$/, "");
  const parsed = parseGitHubUrl(s);
  return parsed.ok ? parsed.webUrl : null;
}

export function checkTarget(raw: string, allowLocal: boolean): TargetCheck {
  const url = normalizeGitHubUrl(raw);
  if (url) {
    const [, , , owner, repo] = url.split("/");
    return { ok: true, target: url, kind: "github", owner, repo };
  }
  const trimmed = raw.trim();
  if (allowLocal && trimmed.startsWith("/") && !/[\u0000-\u001f\u007f]/.test(trimmed) && !trimmed.split("/").includes("..")) {
    return { ok: true, target: trimmed, kind: "local" };
  }
  return {
    ok: false,
    reason: allowLocal
      ? "Enter a public GitHub repository URL (https://github.com/owner/repo) or an absolute folder path."
      : "Enter a public GitHub repository URL, like https://github.com/owner/repo.",
  };
}

/** "owner/repo" for display, or the last path segment for local folders. */
export function displayName(target: string): string {
  const url = normalizeGitHubUrl(target);
  if (url) return url.slice("https://github.com/".length);
  const parts = target.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? target;
}

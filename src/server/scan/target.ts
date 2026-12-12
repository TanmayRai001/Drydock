/**
 * Early validation of the scan target. The engine validates again; this layer exists so
 * obviously bad input is rejected before it costs a rate-limit slot or a scanner slot.
 *
 * Pure string logic, no Node imports: the scan form reuses it to normalise input.
 */

const OWNER = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})";
const REPO = "[A-Za-z0-9._-]{1,100}";
const GITHUB_URL = new RegExp(`^https://github\\.com/(${OWNER})/(${REPO})$`);

export type TargetCheck =
  | { ok: true; target: string; kind: "github"; owner: string; repo: string }
  | { ok: true; target: string; kind: "local" }
  | { ok: false; reason: string };

/**
 * Accepts "https://github.com/owner/repo", with or without a trailing slash or ".git",
 * "github.com/owner/repo" and "owner/repo". Returns the canonical https URL.
 * Anything else (other hosts, credentials in the URL, query strings, deep links) is refused.
 */
export function normalizeGitHubUrl(input: string): string | null {
  let s = input.trim();
  if (!s || s.length > 300) return null;
  // Control characters and whitespace inside the value are never part of a repo URL.
  if (/[\s\u0000-\u001f\u007f]/.test(s)) return null;
  if (/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(s)) s = `https://github.com/${s}`;
  else if (/^(www\.)?github\.com\//i.test(s)) s = `https://${s}`;
  s = s.replace(/^http:\/\//i, "https://").replace(/^https:\/\/www\.github\.com\//i, "https://github.com/");
  s = s.replace(/^https:\/\/github\.com\//i, "https://github.com/");
  s = s.replace(/\/+$/, "");
  // A link to a branch ("…/tree/main") scans the default branch of the same repository.
  s = s.replace(/^(https:\/\/github\.com\/[^/]+\/[^/]+)\/tree\/[^?#]+$/, "$1");
  s = s.replace(/\.git$/i, "");
  const m = GITHUB_URL.exec(s);
  if (!m) return null;
  const repo = m[2];
  if (repo === "." || repo === ".." || repo.startsWith(".")) return null;
  return `https://github.com/${m[1]}/${repo}`;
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

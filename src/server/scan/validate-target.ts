import { parseGitHubUrl } from "@/engine/github-url";
import { checkTarget } from "./target";

export type ServerTargetCheck = { ok: true; target: string } | { ok: false; reason: string };

/**
 * Server-side early validation, before a rate-limit or scanner slot is used. The normaliser
 * accepts friendly forms ("owner/repo", "github.com/owner/repo") and hands the result to the
 * engine's parseGitHubUrl, the single authority on what a scannable GitHub URL is. When the
 * input is refused, parseGitHubUrl's message says why (port, credentials, other host…).
 */
export function validateTarget(raw: string, allowLocal: boolean): ServerTargetCheck {
  const local = checkTarget(raw, allowLocal);
  if (local.ok && local.kind === "local") return { ok: true, target: local.target };

  const candidate = local.ok ? local.target : raw;
  const parsed = parseGitHubUrl(candidate);
  if (parsed.ok) return { ok: true, target: parsed.webUrl };
  return { ok: false, reason: local.ok ? parsed.message : parsed.message || local.reason };
}

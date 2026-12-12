import { parseGitHubUrl } from "@/engine/fetch";
import { checkTarget } from "./target";

export type ServerTargetCheck = { ok: true; target: string } | { ok: false; reason: string };

/**
 * Server-side early validation. Our normaliser accepts friendly forms ("owner/repo",
 * "github.com/owner/repo"); the engine's parseGitHubUrl is the final authority on what a
 * scannable GitHub URL is, so every GitHub target passes through it before a slot is used.
 */
export function validateTarget(raw: string, allowLocal: boolean): ServerTargetCheck {
  const local = checkTarget(raw, allowLocal);
  if (local.ok && local.kind === "local") return { ok: true, target: local.target };

  const candidate = local.ok ? local.target : raw;
  const parsed = parseGitHubUrl(candidate);
  if (parsed.ok) return { ok: true, target: parsed.webUrl };
  return { ok: false, reason: local.ok ? parsed.message : parsed.message || local.reason };
}

// CONTRACT (implemented by the AI-layer work). The product must work with provider "none".
//
// The model never decides whether a bug exists. It only rewrites the explanation and drafts a
// patch, and the patch is returned only if the deterministic re-scan (patchFromReplacement ->
// verifyPatch) says it parses, removes the finding and adds nothing new. See docs/AI.md.
//
// Server-only module (uses node:https and node:crypto). Browser code may `import type` from here.
import { hasRedactionMark, patchFromReplacement } from "../fix";
import type { Finding, Patch } from "../types";
import { AiError } from "./errors";
import { parseModelReply } from "./parse";
import { readAiPolicy, resolveProvider, type AiPolicy } from "./policy";
import { buildPrompt } from "./prompt";
import { anthropicComplete } from "./providers/anthropic";
import { ollamaComplete } from "./providers/ollama";
import { openAiCompatibleComplete } from "./providers/openai-compatible";
import { scrubSecrets } from "./scrub";

export { AiError, isAiError, type AiErrorCode } from "./errors";
export { readAiPolicy, type AiPolicy } from "./policy";

export type ProviderId = "none" | "ollama" | "anthropic" | "openai-compatible";

export interface ProviderConfig {
  provider: ProviderId;
  /** Model name, e.g. a local coder model for Ollama. */
  model?: string;
  /** Bring-your-own key. Used for this request only: never stored, never logged. */
  apiKey?: string;
  /** Base URL for ollama / openai-compatible. Server-side allow-list applies. */
  baseUrl?: string;
}

export interface AiFixResult {
  /** Rewritten plain-English explanation, or null when the provider is "none" or failed. */
  explanation: string | null;
  /** A verified patch, or null. AI patches that fail verification are never returned as fixes. */
  patch: Patch | null;
  note?: string;
}

export const NOTES = {
  none: "AI is turned off. The finding's explanation and fix prompt above come from Shipcheck's own rules.",
  noContext: "Shipcheck didn't capture a code region for this finding, so there is nothing for the AI to rewrite. Use the fix prompt instead.",
  unverified: "The AI's patch didn't pass verification, so it isn't shown.",
  dismissive: "The AI's explanation questioned the finding itself, so it was dropped. Detection is decided by Shipcheck's rules, not the AI.",
  redacted: "This code contains a secret that Shipcheck redacted, so an AI patch couldn't match your real file. Rotate the key and use the fix prompt instead.",
} as const;

/** Seam for tests: the patch engine's builder/verifier. Production code never reassigns it. */
export const fixDeps = { patchFromReplacement };

/** Accept only a patch the re-scan verified, for this finding, written by the AI. */
function verifiedAiPatch(finding: Finding, replacement: string): Patch | null {
  let patch: Patch | null;
  try {
    patch = fixDeps.patchFromReplacement(finding, replacement, "ai");
  } catch {
    return null;
  }
  if (!patch || patch.source !== "ai" || patch.verification?.verified !== true) return null;
  if (patch.findingId !== finding.id || patch.file !== finding.file) return null;
  const v = patch.verification;
  if (!v.parses || !v.findingGone || v.newFindings !== 0) return null;
  return patch;
}

/**
 * Like aiFix, but throws AiError (with a code the API maps to a status) instead of folding
 * failures into a note. Used by POST /api/fix.
 */
export async function runAiFix(finding: Finding, config: ProviderConfig, signal?: AbortSignal, policy: AiPolicy = readAiPolicy()): Promise<AiFixResult> {
  if (!config || config.provider === "none") return { explanation: null, patch: null, note: NOTES.none };

  const target = resolveProvider(config, policy);
  const original = finding.context?.code ?? "";
  if (!finding.context || !original.trim()) return { explanation: null, patch: null, note: NOTES.noContext };

  const prompt = buildPrompt(finding);
  const request = { prompt, signal };
  let reply: string;
  switch (target.provider) {
    case "ollama":
      reply = await ollamaComplete(target, request);
      break;
    case "anthropic":
      reply = await anthropicComplete(target, request);
      break;
    case "openai-compatible":
      reply = await openAiCompatibleComplete(target, request);
      break;
  }
  if (signal?.aborted) throw new AiError("aborted", "The request was cancelled.");

  const secrets = "apiKey" in target ? [target.apiKey] : [];
  const parsed = parseModelReply(scrubSecrets(reply, secrets), original);
  if (!parsed.ok) {
    throw new AiError(
      "provider_error",
      "The model's reply wasn't in the expected JSON format. Small local models sometimes do this: try again, or try a larger model.",
    );
  }

  const notes: string[] = [];
  if (parsed.explanationDropped === "dismissive") notes.push(NOTES.dismissive);

  let patch: Patch | null = null;
  if (hasRedactionMark(original)) {
    notes.push(NOTES.redacted);
  } else if (parsed.replacement?.ok) {
    patch = verifiedAiPatch(finding, parsed.replacement.code);
    if (!patch) notes.push(NOTES.unverified);
  } else {
    notes.push(`${parsed.replacement?.reason ?? "The AI didn't return replacement code."} No patch is shown.`);
  }

  const result: AiFixResult = { explanation: parsed.explanation, patch };
  if (notes.length) result.note = notes.join(" ");
  return result;
}

/**
 * Explain a finding and draft a verified patch with the configured provider. Never throws:
 * failures come back as `{ explanation: null, patch: null, note }` with a safe message.
 */
export async function aiFix(finding: Finding, config: ProviderConfig, signal?: AbortSignal): Promise<AiFixResult> {
  try {
    return await runAiFix(finding, config, signal);
  } catch (err) {
    const note = err instanceof AiError ? err.message : "The AI request failed.";
    return { explanation: null, patch: null, note: scrubSecrets(note, [config?.apiKey]) };
  }
}

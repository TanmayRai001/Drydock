// CONTRACT (implemented by the AI-layer work). The product must work with provider "none".
import type { Finding, Patch } from "../types";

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

export async function aiFix(_finding: Finding, _config: ProviderConfig, _signal?: AbortSignal): Promise<AiFixResult> {
  return { explanation: null, patch: null, note: "not implemented" };
}

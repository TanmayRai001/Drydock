/**
 * Anthropic Messages API with the user's own key, called over raw HTTPS (no SDK: the project
 * adds no dependencies). The URL is fixed; the model id is a required user setting.
 */
import { AiError } from "../errors";
import { requestJson } from "../http";
import { transport } from "../net";
import { MAX_RESPONSE_BYTES, type CompletionRequest } from "./types";

export const ANTHROPIC_VERSION = "2026-10-21";

export interface AnthropicTarget {
  url: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
}

export async function anthropicComplete(target: AnthropicTarget, req: CompletionRequest): Promise<string> {
  const data = await requestJson(transport.fetch, target.url, {
    providerName: "Anthropic",
    timeoutMs: target.timeoutMs,
    maxBytes: MAX_RESPONSE_BYTES,
    signal: req.signal,
    secrets: [target.apiKey],
    headers: { "x-api-key": target.apiKey, "anthropic-version": ANTHROPIC_VERSION },
    // No sampling parameters: API version 2026-10-21 rejects temperature/top_p/top_k. Recent
    // models think before answering, and thinking counts toward max_tokens, so leave headroom.
    body: {
      model: target.model,
      max_tokens: 16000,
      system: req.prompt.system,
      messages: [{ role: "user", content: req.prompt.user }],
    },
  });
  const msg = data as { content?: unknown; stop_reason?: unknown } | null;
  if (msg?.stop_reason === "refusal") throw new AiError("provider_error", "Anthropic declined to answer this request.");
  const blocks = Array.isArray(msg?.content) ? msg.content : [];
  const text = blocks
    .filter((b): b is { type: "text"; text: string } => !!b && typeof b === "object" && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string")
    .map((b) => b.text)
    .join("");
  if (!text) throw new AiError("provider_error", "Anthropic's reply didn't contain any text.");
  return text;
}
